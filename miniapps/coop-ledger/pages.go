// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// The pages of coop-ledger. Who does what:
//   - the manager and the accountant keep the ledger, the settlements and prepare a distribution;
//   - the manager names the supervisory board (until the core has a supervisor role) and records the general
//     assembly's approval;
//   - a member of the board, never the preparer and never a manager, checks a distribution;
//   - a member (farmer) sees their own settlements and benefit slips.

const (
	listShown         = 300
	maxNoteChars      = 200
	maxRefChars       = 80
	auditOpSettlement = "SETTLEMENT_ISSUED"
	auditOpApproved   = "DISTRIBUTION_APPROVED"
)

var (
	seasonPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$`)
	uuidPattern   = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	kindLabels    = map[string]string{"SALE": "Bán sản phẩm", "PURCHASE": "Mua vật tư", "SERVICE_FEE": "Phí dịch vụ", "INTEREST": "Lãi cho vay",
		"OTHER_INCOME": "Thu khác", "OTHER_COST": "Chi khác"}
	// Internal debt, written by documents of other plugins and never by hand: shown apart, kept out of the results.
	debtKindLabels  = map[string]string{"ADVANCE": "Tạm ứng điện", "LOAN_DISBURSEMENT": "Giải ngân vật tư", "LOAN_REPAYMENT": "Trả nợ", "SETTLEMENT_OFFSET": "Bù trừ khi quyết toán"}
	kindOrder       = []string{"SALE", "PURCHASE", "SERVICE_FEE", "INTEREST", "OTHER_INCOME", "OTHER_COST"}
	settlementState = map[string]string{"DRAFT": "Nháp", "ISSUED": "Đã phát hành", "PAID": "Đã trả", "VOID": "Đã huỷ"}
	distState       = map[string]string{"DRAFT": "Nháp", "CHECKED": "Ban kiểm soát đã kiểm tra", "APPROVED": "Đại hội đã duyệt"}
)

func hasuraRole(c Claims) string {
	for _, role := range []string{"manager", "accountant", "officer", "farmer"} {
		if c.Has(role) {
			return role
		}
	}
	return ""
}

func (s *Server) households(r *http.Request, c Claims) ([]Household, bool) {
	list, err := s.core.Households(r.Context(), r.Header.Get("Authorization"), hasuraRole(c))
	if err != nil {
		s.logf("households: %v", err)
		return nil, false
	}
	return list, true
}

func findHousehold(list []Household, id string) (Household, bool) {
	for _, h := range list {
		if h.ID == id {
			return h, true
		}
	}
	return Household{}, false
}

// isSupervisor: the caller's account is on the board the manager named.
func (s *Server) isSupervisor(r *http.Request, c Claims) (bool, error) {
	list, err := s.store.ListSupervisors(r.Context(), c.Htx)
	if err != nil {
		return false, err
	}
	for _, sv := range list {
		if sv.UserID == c.Sub {
			return true, nil
		}
	}
	return false, nil
}

// ---- postings ----

type PostingsPage struct {
	Year       int
	Postings   []Posting
	Debts      []Posting // the group "Công nợ nội bộ"
	NoSeason   bool      // a posting of a document has no season: the calendar lacks one
	Unassigned int       // documents waiting for a member
	Internal   int64
	External   int64
	Households []Household
	Known      bool
	Kinds      []Option
	Today      time.Time
}

// Option is one choice of a select.
type Option struct{ Value, Label string }

func yearOf(r *http.Request, now time.Time) int {
	if y, err := strconv.Atoi(r.Form.Get("year")); err == nil && y >= 2000 && y <= 2100 {
		return y
	}
	return vietnamDay(now).Year()
}

func (s *Server) postingsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	year := yearOf(r, s.cfg.Now())
	list, err := s.store.ListPostings(r.Context(), c.Htx, year, listShown)
	if err != nil {
		s.serverError(w, "list postings", err)
		return
	}
	internal, external, err := s.store.YearResults(r.Context(), c.Htx, year)
	if err != nil {
		s.serverError(w, "year results", err)
		return
	}
	page := PostingsPage{Year: year, Internal: internal, External: external, Today: vietnamDay(s.cfg.Now())}
	for _, p := range list {
		if debtKindLabels[p.Kind] != "" {
			page.Debts = append(page.Debts, p)
			continue
		}
		page.Postings = append(page.Postings, p)
		page.NoSeason = page.NoSeason || (p.SourceApp != "manual" && p.SeasonCode == "")
	}
	waiting, err := s.store.ListUnassigned(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list unassigned", err)
		return
	}
	page.Unassigned = len(waiting)
	for _, k := range kindOrder {
		page.Kinds = append(page.Kinds, Option{k, kindLabels[k]})
	}
	page.Households, page.Known = s.households(r, c)
	s.render(w, r, status, "postings", "Sổ cái HTX", errMsg, "", page)
}

func (s *Server) listPostings(w http.ResponseWriter, r *http.Request, c Claims) {
	s.postingsPage(w, r, c, http.StatusOK, "")
}

// addPosting writes one line by hand (source "manual"); a cost is entered as a positive number and stored negative.
func (s *Server) addPosting(w http.ResponseWriter, r *http.Request, c Claims) {
	bad := func(status int, msg string) { s.postingsPage(w, r, c, status, msg) }
	p := Posting{Scope: r.Form.Get("scope"), Kind: r.Form.Get("kind"), HouseholdID: r.Form.Get("household_id"),
		Note: strings.TrimSpace(r.Form.Get("note")), SeasonCode: strings.TrimSpace(r.Form.Get("season_code")), SourceApp: "manual", SourceRef: strings.TrimSpace(r.Form.Get("source_ref")), CreatedByName: c.Name}
	on, okOn := parseDay(r.Form.Get("posted_on"))
	amount, okAmount := parseMoney(r.Form.Get("amount_vnd"))
	usage, okUsage := int64(0), true
	if v := strings.TrimSpace(r.Form.Get("service_usage_vnd")); v != "" && v != "0" {
		usage, okUsage = parseMoney(v)
	}
	today := vietnamDay(s.cfg.Now())
	switch {
	case p.Scope != "INTERNAL" && p.Scope != "EXTERNAL":
		bad(http.StatusUnprocessableEntity, "Chọn giao dịch nội bộ (với thành viên) hay bên ngoài.")
		return
	case kindLabels[p.Kind] == "":
		bad(http.StatusUnprocessableEntity, "Chọn loại bút toán.")
		return
	case !okOn || on.After(today) || on.Year() < today.Year()-1:
		bad(http.StatusUnprocessableEntity, "Ngày ghi sổ phải trong năm nay hoặc năm trước, không sau hôm nay.")
		return
	case !okAmount:
		bad(http.StatusUnprocessableEntity, "Số tiền là số đồng lớn hơn 0 (khoản chi cũng nhập số dương).")
		return
	case !okUsage:
		bad(http.StatusUnprocessableEntity, "Giá trị sử dụng dịch vụ là số đồng, 0 trở lên.")
		return
	case utf8.RuneCountInString(p.Note) > maxNoteChars || utf8.RuneCountInString(p.SourceRef) > maxRefChars:
		bad(http.StatusUnprocessableEntity, "Ghi chú tối đa 200 ký tự, số chứng từ tối đa 80 ký tự.")
		return
	case p.SeasonCode != "" && !seasonPattern.MatchString(p.SeasonCode):
		bad(http.StatusUnprocessableEntity, `Mã vụ gồm chữ, số, "-" hoặc "_", tối đa 20 ký tự.`)
		return
	case p.Scope == "INTERNAL" && p.HouseholdID == "":
		bad(http.StatusUnprocessableEntity, "Giao dịch nội bộ phải gắn với một thành viên.")
		return
	case usage > 0 && p.Scope != "INTERNAL":
		bad(http.StatusUnprocessableEntity, "Chỉ giao dịch nội bộ với thành viên mới có giá trị sử dụng dịch vụ.")
		return
	}
	p.PostedOn, p.ServiceUsageVND = on, usage
	p.AmountVND = amount
	if p.Kind == "PURCHASE" || p.Kind == "OTHER_COST" {
		p.AmountVND = -amount
	}
	if p.HouseholdID != "" {
		list, known := s.households(r, c)
		if !known {
			bad(http.StatusBadGateway, "Chưa đọc được danh sách nông hộ từ lõi. Thử lại sau.")
			return
		}
		h, ok := findHousehold(list, p.HouseholdID)
		if !ok {
			bad(http.StatusUnprocessableEntity, "Thành viên không có trong danh sách nông hộ của HTX.")
			return
		}
		p.HouseholdName = h.Name
	}
	if err := s.store.AddPosting(r.Context(), c.Htx, p); errors.Is(err, errDuplicate) {
		bad(http.StatusConflict, "Chứng từ "+p.SourceRef+" đã được ghi sổ.")
		return
	} else if err != nil {
		s.serverError(w, "add posting", err)
		return
	}
	s.redirect(w, r, "/postings?year="+strconv.Itoa(on.Year()))
}

// ---- settlements ----

type SettlementRow struct {
	Settlement Settlement
	State      string
	Late       bool // issued with a positive net, not paid, past the seven days the cooperative has to pay
}

type SettlementsPage struct {
	Rows       []SettlementRow
	Households []Household
	Known      bool
}

func (s *Server) settlementsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	list, err := s.store.ListSettlements(r.Context(), c.Htx, listShown)
	if err != nil {
		s.serverError(w, "list settlements", err)
		return
	}
	today := vietnamDay(s.cfg.Now())
	page := SettlementsPage{}
	for _, st := range list {
		page.Rows = append(page.Rows, SettlementRow{Settlement: st, State: settlementState[st.Status],
			Late: st.Status == "ISSUED" && st.NetVND > 0 && st.DueOn != nil && today.After(*st.DueOn)})
	}
	page.Households, page.Known = s.households(r, c)
	s.render(w, r, status, "settlements", "Quyết toán vụ", errMsg, "", page)
}

func (s *Server) listSettlements(w http.ResponseWriter, r *http.Request, c Claims) {
	s.settlementsPage(w, r, c, http.StatusOK, "")
}

// money reads an amount of dong that may be 0 (an empty field is 0).
func moneyOrZero(value string) (int64, bool) {
	value = strings.TrimSpace(value)
	if value == "" || value == "0" {
		return 0, true
	}
	return parseMoney(value)
}

// addSettlement drafts a member's season settlement. Until core.outbox, the four amounts are copied by hand from the
// joint lots (shrimp-farm) and the loan contracts (coop-finance).
func (s *Server) addSettlement(w http.ResponseWriter, r *http.Request, c Claims) {
	bad := func(status int, msg string) { s.settlementsPage(w, r, c, status, msg) }
	st := Settlement{HouseholdID: r.Form.Get("household_id"), SeasonCode: strings.TrimSpace(r.Form.Get("season_code")), CreatedByName: c.Name}
	sales, ok1 := moneyOrZero(r.Form.Get("sales_vnd"))
	principal, ok2 := moneyOrZero(r.Form.Get("principal_vnd"))
	interest, ok3 := moneyOrZero(r.Form.Get("interest_vnd"))
	fee, ok4 := moneyOrZero(r.Form.Get("service_fee_vnd"))
	switch {
	case !seasonPattern.MatchString(st.SeasonCode):
		bad(http.StatusUnprocessableEntity, `Mã vụ gồm chữ, số, "-" hoặc "_", tối đa 20 ký tự.`)
		return
	case !ok1 || !ok2 || !ok3 || !ok4:
		bad(http.StatusUnprocessableEntity, "Bốn khoản là số đồng, 0 trở lên.")
		return
	}
	list, known := s.households(r, c)
	if !known {
		bad(http.StatusBadGateway, "Chưa đọc được danh sách nông hộ từ lõi. Thử lại sau.")
		return
	}
	h, ok := findHousehold(list, st.HouseholdID)
	if !ok {
		bad(http.StatusUnprocessableEntity, "Thành viên không có trong danh sách nông hộ của HTX.")
		return
	}
	st.HouseholdName, st.SalesVND, st.PrincipalVND, st.InterestVND, st.ServiceFeeVND = h.Name, sales, principal, interest, fee
	st.NetVND = SettlementNet(sales, principal, interest, fee)
	if _, err := s.store.CreateSettlement(r.Context(), c.Htx, st); errors.Is(err, errDuplicate) {
		bad(http.StatusConflict, "Thành viên này đã có bảng quyết toán vụ "+st.SeasonCode+".")
		return
	} else if err != nil {
		s.serverError(w, "create settlement", err)
		return
	}
	s.redirect(w, r, "/settlements")
}

// stepSettlement issues (audited, due in seven days), marks paid or voids a draft.
func (s *Server) stepSettlement(w http.ResponseWriter, r *http.Request, c Claims) {
	id, step := r.PathValue("id"), r.PathValue("step")
	if !uuidPattern.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	today := vietnamDay(s.cfg.Now())
	var done bool
	var err, auditErr error
	switch step {
	case "issue":
		done, err = s.store.IssueSettlement(r.Context(), c.Htx, id, today, func() error {
			auditErr = s.core.RecordAudit(r.Context(), userCaller(r), auditOpSettlement, "settlement:"+id, map[string]any{"issued_on": today.Format(dateLayout)})
			return auditErr
		})
	case "pay":
		done, err = s.store.PaySettlement(r.Context(), c.Htx, id, today)
	case "void":
		done, err = s.store.VoidSettlement(r.Context(), c.Htx, id)
	default:
		http.NotFound(w, r)
		return
	}
	if auditErr != nil {
		s.logf("settlement not issued, the audit event failed: %v", auditErr)
		s.settlementsPage(w, r, c, http.StatusBadGateway, "Chưa ghi được vào chuỗi kiểm toán nên chưa phát hành. Thử lại sau.")
		return
	}
	if err != nil {
		s.serverError(w, "settlement "+step, err)
		return
	}
	if !done {
		message := "Bảng quyết toán không ở bước cho phép việc này."
		if step == "pay" {
			message += " Bảng có thực lĩnh âm là thành viên còn nợ, không đánh dấu đã trả."
		}
		s.settlementsPage(w, r, c, http.StatusConflict, message)
		return
	}
	s.redirect(w, r, "/settlements")
}

// ---- supervisory board ----

type SupervisorsPage struct {
	Supervisors []Supervisor
	Households  []Household
	Known       bool
}

func (s *Server) supervisorsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	list, err := s.store.ListSupervisors(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list supervisors", err)
		return
	}
	page := SupervisorsPage{Supervisors: list}
	page.Households, page.Known = s.households(r, c)
	s.render(w, r, status, "supervisors", "Ban kiểm soát", errMsg, "", page)
}

func (s *Server) listSupervisors(w http.ResponseWriter, r *http.Request, c Claims) {
	s.supervisorsPage(w, r, c, http.StatusOK, "")
}

// addSupervisor names a member with an account to the board.
func (s *Server) addSupervisor(w http.ResponseWriter, r *http.Request, c Claims) {
	list, known := s.households(r, c)
	if !known {
		s.supervisorsPage(w, r, c, http.StatusBadGateway, "Chưa đọc được danh sách nông hộ từ lõi. Thử lại sau.")
		return
	}
	h, ok := findHousehold(list, r.Form.Get("household_id"))
	if !ok || h.KeycloakUserID == "" {
		s.supervisorsPage(w, r, c, http.StatusUnprocessableEntity, "Chọn một thành viên có tài khoản trong hệ thống.")
		return
	}
	if h.KeycloakUserID == c.Sub {
		s.supervisorsPage(w, r, c, http.StatusUnprocessableEntity, "Trưởng HTX không tự đưa mình vào Ban kiểm soát.")
		return
	}
	if err := s.store.AddSupervisor(r.Context(), c.Htx, Supervisor{UserID: h.KeycloakUserID, HouseholdName: h.Name, NamedByName: c.Name}); err != nil {
		s.serverError(w, "add supervisor", err)
		return
	}
	s.redirect(w, r, "/supervisors")
}

func (s *Server) removeSupervisor(w http.ResponseWriter, r *http.Request, c Claims) {
	user := r.Form.Get("user_id")
	if user == "" || len(user) > 128 {
		http.NotFound(w, r)
		return
	}
	if err := s.store.RemoveSupervisor(r.Context(), c.Htx, user); err != nil {
		s.serverError(w, "remove supervisor", err)
		return
	}
	s.redirect(w, r, "/supervisors")
}

// ---- distributions ----

type DistributionsPage struct {
	Rows       []DistRow
	CanPrepare bool
	Year       int
}

type DistRow struct {
	Distribution Distribution
	State        string
}

// mayReadDistributions: the manager, the accountant and the board.
func (s *Server) mayReadDistributions(w http.ResponseWriter, r *http.Request, c Claims) bool {
	if c.Has("manager") || c.Has("accountant") {
		return true
	}
	board, err := s.isSupervisor(r, c)
	if err != nil {
		s.serverError(w, "supervisors", err)
		return false
	}
	if !board {
		s.forbidden(w)
	}
	return board
}

func (s *Server) distributionsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	if !s.mayReadDistributions(w, r, c) {
		return
	}
	list, err := s.store.ListDistributions(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list distributions", err)
		return
	}
	page := DistributionsPage{CanPrepare: c.Has("manager") || c.Has("accountant"), Year: vietnamDay(s.cfg.Now()).Year() - 1}
	for _, d := range list {
		page.Rows = append(page.Rows, DistRow{Distribution: d, State: distState[d.Status]})
	}
	s.render(w, r, status, "distributions", "Phân phối thu nhập", errMsg, "", page)
}

func (s *Server) listDistributions(w http.ResponseWriter, r *http.Request, c Claims) {
	s.distributionsPage(w, r, c, http.StatusOK, "")
}

// addDistribution computes a draft from the year's postings: the internal and external results, the funds, and each
// member's part by use of services.
func (s *Server) addDistribution(w http.ResponseWriter, r *http.Request, c Claims) {
	bad := func(status int, msg string) { s.distributionsPage(w, r, c, status, msg) }
	year, yearErr := strconv.Atoi(strings.TrimSpace(r.Form.Get("fiscal_year")))
	fund, okFund := parseBP(r.Form.Get("fund_pct"))
	thisYear := vietnamDay(s.cfg.Now()).Year()
	switch {
	case yearErr != nil || year < 2000 || year > thisYear:
		bad(http.StatusUnprocessableEntity, "Năm tài chính phải là một năm đã qua hoặc năm nay.")
		return
	case !okFund || fund > 10000:
		bad(http.StatusUnprocessableEntity, "Phần trích quỹ là phần trăm từ 0 đến 100.")
		return
	}
	internal, external, err := s.store.YearResults(r.Context(), c.Htx, year)
	if err != nil {
		s.serverError(w, "year results", err)
		return
	}
	usage, err := s.store.YearUsage(r.Context(), c.Htx, year)
	if err != nil {
		s.serverError(w, "year usage", err)
		return
	}
	d := Distribution{FiscalYear: year, InternalResultVND: internal, ExternalResultVND: external, FundBP: fund,
		DistributableVND: Distributable(internal, fund), PreparedBySub: c.Sub, PreparedByName: c.Name}
	for _, u := range usage {
		d.TotalUsageVND += u.UsageVND
	}
	lines := Distribute(d.DistributableVND, usage)
	if d.DistributableVND > 0 && len(lines) == 0 {
		bad(http.StatusUnprocessableEntity, "Năm "+strconv.Itoa(year)+" chưa có giá trị sử dụng dịch vụ của thành viên nào, nên chưa chia được.")
		return
	}
	id, err := s.store.CreateDistribution(r.Context(), c.Htx, d, lines)
	if errors.Is(err, errDuplicate) {
		bad(http.StatusConflict, "Năm "+strconv.Itoa(year)+" đã có bảng phân phối. Huỷ bản nháp để lập lại.")
		return
	}
	if err != nil {
		s.serverError(w, "create distribution", err)
		return
	}
	s.redirect(w, r, "/distributions/"+id)
}

type DistributionPage struct {
	Distribution Distribution
	State        string
	Lines        []Line
	CanCheck     bool
	CanApprove   bool
	CanDiscard   bool
	Today        time.Time
}

func (s *Server) distributionOf(w http.ResponseWriter, r *http.Request, c Claims) (Distribution, []Line, bool) {
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		http.NotFound(w, r)
		return Distribution{}, nil, false
	}
	d, lines, found, err := s.store.GetDistribution(r.Context(), c.Htx, id)
	if err != nil {
		s.serverError(w, "get distribution", err)
		return Distribution{}, nil, false
	}
	if !found {
		http.NotFound(w, r)
		return Distribution{}, nil, false
	}
	return d, lines, true
}

func (s *Server) distributionPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	if !s.mayReadDistributions(w, r, c) {
		return
	}
	d, lines, ok := s.distributionOf(w, r, c)
	if !ok {
		return
	}
	board, err := s.isSupervisor(r, c)
	if err != nil {
		s.serverError(w, "supervisors", err)
		return
	}
	page := DistributionPage{Distribution: d, State: distState[d.Status], Lines: lines, Today: vietnamDay(s.cfg.Now()),
		CanCheck:   d.Status == "DRAFT" && board && !c.Has("manager") && d.PreparedBySub != c.Sub,
		CanApprove: d.Status == "CHECKED" && c.Has("manager"),
		CanDiscard: d.Status == "DRAFT" && (c.Has("manager") || c.Has("accountant"))}
	s.render(w, r, status, "distribution", "Phân phối thu nhập năm "+strconv.Itoa(d.FiscalYear), errMsg, "", page)
}

func (s *Server) showDistribution(w http.ResponseWriter, r *http.Request, c Claims) {
	s.distributionPage(w, r, c, http.StatusOK, "")
}

// checkDistribution is the board's check: a named member who did not prepare it and is not a manager.
func (s *Server) checkDistribution(w http.ResponseWriter, r *http.Request, c Claims) {
	board, err := s.isSupervisor(r, c)
	if err != nil {
		s.serverError(w, "supervisors", err)
		return
	}
	if !board || c.Has("manager") {
		s.forbidden(w)
		return
	}
	d, _, ok := s.distributionOf(w, r, c)
	if !ok {
		return
	}
	if d.PreparedBySub == c.Sub {
		s.distributionPage(w, r, c, http.StatusConflict, "Người lập bảng không tự kiểm tra bảng của mình.")
		return
	}
	done, err := s.store.CheckDistribution(r.Context(), c.Htx, d.ID, c.Sub, c.Name, s.cfg.Now())
	if err != nil {
		s.serverError(w, "check distribution", err)
		return
	}
	if !done {
		s.distributionPage(w, r, c, http.StatusConflict, "Bảng không còn ở bước nháp.")
		return
	}
	s.redirect(w, r, "/distributions/"+d.ID)
}

// approveDistribution records the general assembly's decision (its minutes number and date), audited.
func (s *Server) approveDistribution(w http.ResponseWriter, r *http.Request, c Claims) {
	d, _, ok := s.distributionOf(w, r, c)
	if !ok {
		return
	}
	ref := strings.TrimSpace(r.Form.Get("assembly_ref"))
	on, okOn := parseDay(r.Form.Get("approved_on"))
	today := vietnamDay(s.cfg.Now())
	if ref == "" || utf8.RuneCountInString(ref) > maxRefChars || !okOn || on.After(today) || on.Year() < d.FiscalYear {
		s.distributionPage(w, r, c, http.StatusUnprocessableEntity, "Nhập số biên bản Đại hội và ngày Đại hội duyệt (không sau hôm nay, không trước năm tài chính).")
		return
	}
	var auditErr error
	done, err := s.store.ApproveDistribution(r.Context(), c.Htx, d.ID, ref, on, func() error {
		auditErr = s.core.RecordAudit(r.Context(), userCaller(r), auditOpApproved, "distribution:"+d.ID,
			map[string]any{"fiscal_year": d.FiscalYear, "distributable_vnd": d.DistributableVND, "assembly_ref": ref})
		return auditErr
	})
	if auditErr != nil {
		s.logf("distribution not approved, the audit event failed: %v", auditErr)
		s.distributionPage(w, r, c, http.StatusBadGateway, "Chưa ghi được vào chuỗi kiểm toán nên chưa ghi Đại hội duyệt. Thử lại sau.")
		return
	}
	if err != nil {
		s.serverError(w, "approve distribution", err)
		return
	}
	if !done {
		s.distributionPage(w, r, c, http.StatusConflict, "Bảng phải được Ban kiểm soát kiểm tra trước khi ghi Đại hội duyệt.")
		return
	}
	s.redirect(w, r, "/distributions/"+d.ID)
}

func (s *Server) discardDistribution(w http.ResponseWriter, r *http.Request, c Claims) {
	d, _, ok := s.distributionOf(w, r, c)
	if !ok {
		return
	}
	done, err := s.store.DiscardDistribution(r.Context(), c.Htx, d.ID)
	if err != nil {
		s.serverError(w, "discard distribution", err)
		return
	}
	if !done {
		s.distributionPage(w, r, c, http.StatusConflict, "Chỉ huỷ được bản nháp.")
		return
	}
	s.redirect(w, r, "/distributions")
}

// ---- the member's page ----

type MinePage struct {
	Settlements []SettlementRow
	Slips       []Line
	Known       bool
	Supervisor  bool
}

func (s *Server) mine(w http.ResponseWriter, r *http.Request, c Claims) {
	list, known := s.households(r, c)
	var ids []string
	for _, h := range list {
		ids = append(ids, h.ID)
	}
	page := MinePage{Known: known}
	settlements, err := s.store.ListSettlements(r.Context(), c.Htx, listShown)
	if err != nil {
		s.serverError(w, "list settlements", err)
		return
	}
	today := vietnamDay(s.cfg.Now())
	for _, st := range settlements {
		if _, mine := findHousehold(list, st.HouseholdID); mine && st.Status != "DRAFT" && st.Status != "VOID" {
			page.Settlements = append(page.Settlements, SettlementRow{Settlement: st, State: settlementState[st.Status],
				Late: st.Status == "ISSUED" && st.NetVND > 0 && st.DueOn != nil && today.After(*st.DueOn)})
		}
	}
	if len(ids) > 0 {
		if page.Slips, err = s.store.ApprovedLines(r.Context(), c.Htx, ids); err != nil {
			s.serverError(w, "benefit slips", err)
			return
		}
	}
	if page.Supervisor, err = s.isSupervisor(r, c); err != nil {
		s.serverError(w, "supervisors", err)
		return
	}
	s.render(w, r, http.StatusOK, "mine", "Quyết toán và lợi ích của tôi", "", "", page)
}
