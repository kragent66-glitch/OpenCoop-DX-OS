// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"errors"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// The pages of coop-finance. Who does what:
//   - the manager sets the pool and its caps, and picks a supplier;
//   - the manager and the accountant make loan contracts and record repayments;
//   - the manager, the accountant and the officer run joint purchases and write deliveries;
//   - the member (farmer) confirms receiving a delivery: that is the disbursement. Nobody confirms for them.

const (
	maxItemChars     = 80
	maxUnitChars     = 20
	maxSupplierChars = 80
	maxNoteChars     = 200
	maxQuantity      = 1_000_000_000
	listShown        = 200
	auditOpDisbursed = "LOAN_DISBURSED"
	auditOpRepaid    = "LOAN_REPAID"
)

var (
	seasonPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$`)
	uuidPattern   = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	deliveryState = map[string]string{"PENDING": "Chờ xã viên xác nhận", "CONFIRMED": "Đã giải ngân", "VOID": "Đã huỷ"}
)

func isOffice(c Claims) bool { return c.Has("manager") || c.Has("accountant") || c.Has("officer") }

// hasuraRole is the highest role the caller has, for the households query.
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

// gateStatus turns a store error into the page answer: a gate's refusal is 409 with its text.
func (s *Server) gateStatus(err error) (int, string) {
	var gate *GateError
	switch {
	case errors.As(err, &gate):
		return http.StatusConflict, gate.Msg
	case errors.Is(err, errNoPool):
		return http.StatusConflict, "HTX chưa khai quỹ cho vay nội bộ. Trưởng HTX khai ở trang Quỹ cho vay trước."
	default:
		return 0, ""
	}
}

// ---- the pool ----

type PoolPage struct {
	Pool       Pool
	HasPool    bool
	CanEdit    bool
	MemberCap  int64
	Exposure   Exposure
	OverdueBP  int // overdue as a share of outstanding
	Blocked    bool
	Households []HouseholdLoad
}

// HouseholdLoad is one household's committed amount against the member cap.
type HouseholdLoad struct {
	Name      string
	Committed int64
	Over      bool
}

func (s *Server) poolPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	pool, found, err := s.store.GetPool(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "get pool", err)
		return
	}
	contracts, err := s.store.ListContracts(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list contracts", err)
		return
	}
	today := vietnamDay(s.cfg.Now())
	page := PoolPage{Pool: pool, HasPool: found, CanEdit: c.Has("manager"), Exposure: exposure(contracts, today)}
	if found {
		page.MemberCap = MemberCap(pool)
		page.Blocked = OverdueBlocked(pool, page.Exposure)
	}
	if page.Exposure.Outstanding > 0 {
		page.OverdueBP = int(page.Exposure.Overdue * 10000 / page.Exposure.Outstanding)
	}
	seen := map[string]bool{}
	for _, ct := range contracts {
		if seen[ct.HouseholdID] {
			continue
		}
		seen[ct.HouseholdID] = true
		load := committed(contracts, ct.HouseholdID)
		page.Households = append(page.Households, HouseholdLoad{Name: ct.HouseholdName, Committed: load, Over: found && load > page.MemberCap})
	}
	s.render(w, r, status, "pool", "Quỹ cho vay nội bộ", errMsg, "", page)
}

func (s *Server) showPool(w http.ResponseWriter, r *http.Request, c Claims) {
	s.poolPage(w, r, c, http.StatusOK, "")
}

// savePool is the manager's: the equity lent from and the two caps, each at most 5 % (the database refuses more too).
func (s *Server) savePool(w http.ResponseWriter, r *http.Request, c Claims) {
	equity, okEquity := parseMoney(r.Form.Get("equity_pool_vnd"))
	member, okMember := parseBP(r.Form.Get("max_member_pct"))
	overdue, okOverdue := parseBP(r.Form.Get("max_overdue_pct"))
	switch {
	case !okEquity:
		s.poolPage(w, r, c, http.StatusUnprocessableEntity, "Vốn dùng cho vay nội bộ là số đồng lớn hơn 0.")
		return
	case !okMember || member <= 0 || member > 500 || !okOverdue || overdue <= 0 || overdue > 500:
		s.poolPage(w, r, c, http.StatusUnprocessableEntity, "Hai trần là phần trăm lớn hơn 0 và không quá 5 %.")
		return
	}
	if err := s.store.SavePool(r.Context(), c.Htx, Pool{EquityVND: equity, MaxMemberBP: member, MaxOverdueBP: overdue, UpdatedByName: c.Name}); err != nil {
		s.serverError(w, "save pool", err)
		return
	}
	s.redirect(w, r, "/pool")
}

// ---- contracts and repayments ----

type ContractRow struct {
	Contract    Contract
	Outstanding int64
	Overdue     bool
}

type ContractsPage struct {
	Rows       []ContractRow
	Households []Household
	Known      bool
	CanEdit    bool
	Repayments []Repayment
	Today      time.Time
	Shortfalls []Shortfall // offsets that paid more than the member owed, for the accountant to refund
	Seasons    []Season    // from the ledger's calendar; empty when the ledger is not installed, then the code is typed
	Kinds      map[string]string
}

// Season is one season of coop-ledger's calendar (its read "seasons").
type Season struct {
	Code string `json:"code"`
	Name string `json:"name"`
}

var repaymentKinds = map[string]string{kindPrincipal: "Nợ gốc", kindAdvance: "Hoàn tạm ứng điện", kindOffset: "Bù trừ khi quyết toán"}

func (s *Server) contractsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	contracts, err := s.store.ListContracts(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list contracts", err)
		return
	}
	repayments, err := s.store.ListRepayments(r.Context(), c.Htx, listShown)
	if err != nil {
		s.serverError(w, "list repayments", err)
		return
	}
	today := vietnamDay(s.cfg.Now())
	shortfalls, err := s.store.ListShortfalls(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list shortfalls", err)
		return
	}
	page := ContractsPage{Shortfalls: shortfalls, CanEdit: c.Has("manager") || c.Has("accountant"), Repayments: repayments, Today: today, Kinds: repaymentKinds}
	for _, ct := range contracts {
		page.Rows = append(page.Rows, ContractRow{Contract: ct, Outstanding: ct.Outstanding(), Overdue: ct.Overdue(today)})
	}
	if page.CanEdit {
		page.Households, page.Known = s.households(r, c)
		// The season list is the ledger's; without it (not installed, or it did not answer) the form takes a typed code.
		if err := s.core.Read(r.Context(), Caller{Htx: c.Htx}, "coop-ledger", "seasons", nil, &page.Seasons); err != nil {
			page.Seasons = nil
		}
	}
	s.render(w, r, status, "contracts", "Hợp đồng vay nội bộ", errMsg, "", page)
}

func (s *Server) listContracts(w http.ResponseWriter, r *http.Request, c Claims) {
	s.contractsPage(w, r, c, http.StatusOK, "")
}

// addContract makes a loan contract for a household the caller can read in the core; its limit may not pass the member
// cap of the pool.
func (s *Server) addContract(w http.ResponseWriter, r *http.Request, c Claims) {
	bad := func(status int, msg string) { s.contractsPage(w, r, c, status, msg) }
	ct := Contract{HouseholdID: r.Form.Get("household_id"), SeasonCode: strings.TrimSpace(r.Form.Get("season_code")), CreatedByName: c.Name}
	member := strings.TrimSpace(r.Form.Get("member_user_id"))
	limit, okLimit := parseMoney(r.Form.Get("limit_vnd"))
	rate, okRate := parseBP(r.Form.Get("interest_pct"))
	due, okDue := parseDay(r.Form.Get("due_on"))
	today := vietnamDay(s.cfg.Now())
	switch {
	case !seasonPattern.MatchString(ct.SeasonCode):
		bad(http.StatusUnprocessableEntity, `Mã vụ gồm chữ, số, "-" hoặc "_", tối đa 20 ký tự.`)
		return
	case !okLimit:
		bad(http.StatusUnprocessableEntity, "Hạn mức là số đồng lớn hơn 0.")
		return
	case !okRate || rate > 10000:
		bad(http.StatusUnprocessableEntity, "Lãi suất là phần trăm mỗi năm, từ 0 đến 100, tối đa hai chữ số thập phân.")
		return
	case !okDue || !due.After(today) || due.After(today.AddDate(2, 0, 0)):
		bad(http.StatusUnprocessableEntity, "Hạn trả phải sau hôm nay và trong vòng hai năm.")
		return
	}
	ct.LimitVND, ct.InterestBP, ct.DueOn = limit, rate, due
	list, known := s.households(r, c)
	if !known {
		bad(http.StatusBadGateway, "Chưa đọc được danh sách nông hộ từ lõi. Thử lại sau.")
		return
	}
	memberOK := member == ""
	for _, h := range list {
		if h.ID == ct.HouseholdID {
			ct.HouseholdName = h.Name
			memberOK = memberOK || (h.KeycloakUserID != "" && h.KeycloakUserID == member) // the account must be the household's own
		}
	}
	if ct.HouseholdName == "" {
		bad(http.StatusUnprocessableEntity, "Hộ vay không có trong danh sách nông hộ của HTX.")
		return
	}
	if !memberOK {
		bad(http.StatusUnprocessableEntity, "Tài khoản xã viên không phải của hộ vay này.")
		return
	}
	ct.MemberUserID = member
	pool, found, err := s.store.GetPool(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "get pool", err)
		return
	}
	if !found {
		bad(http.StatusConflict, "HTX chưa khai quỹ cho vay nội bộ. Trưởng HTX khai ở trang Quỹ cho vay trước.")
		return
	}
	if limit > MemberCap(pool) {
		bad(http.StatusConflict, "Hạn mức vượt trần cho vay mỗi thành viên ("+bpText(pool.MaxMemberBP)+" vốn = "+moneyText(MemberCap(pool))+").")
		return
	}
	if _, err := s.store.CreateContract(r.Context(), c.Htx, ct); errors.Is(err, errDuplicateContract) {
		bad(http.StatusConflict, "Hộ này đã có hợp đồng cho vụ "+ct.SeasonCode+".")
		return
	} else if err != nil {
		s.serverError(w, "create contract", err)
		return
	}
	s.redirect(w, r, "/contracts")
}

// addRepayment records principal paid back (at most what the contract owes), or an electricity advance paid back (at most what the
// household owes of them), in the audit chain; the loan.repaid event goes with it.
func (s *Server) addRepayment(w http.ResponseWriter, r *http.Request, c Claims) {
	bad := func(status int, msg string) { s.contractsPage(w, r, c, status, msg) }
	rp := Repayment{ContractID: r.Form.Get("contract_id"), RecordedByName: c.Name, Kind: r.Form.Get("kind")}
	amount, okAmount := parseMoney(r.Form.Get("amount_vnd"))
	paid, okPaid := parseDay(r.Form.Get("paid_on"))
	today := vietnamDay(s.cfg.Now())
	switch {
	case rp.Kind != "" && rp.Kind != kindPrincipal && rp.Kind != kindAdvance:
		bad(http.StatusUnprocessableEntity, "Chọn khoản trả nợ gốc hoặc hoàn tạm ứng điện.")
		return
	case !uuidPattern.MatchString(rp.ContractID):
		bad(http.StatusUnprocessableEntity, "Chọn hợp đồng.")
		return
	case !okAmount:
		bad(http.StatusUnprocessableEntity, "Số trả là số đồng lớn hơn 0.")
		return
	case !okPaid || paid.After(today) || paid.Before(today.AddDate(0, 0, -30)):
		bad(http.StatusUnprocessableEntity, "Ngày trả phải từ 30 ngày trước tới hôm nay.")
		return
	}
	rp.AmountVND, rp.PaidOn = amount, paid
	err := s.store.AddRepayment(r.Context(), c.Htx, rp,
		func(contracts []Contract) error {
			if rp.Kind == kindAdvance { // the store checks it against the household's advances
				if _, ok := findContract(contracts, rp.ContractID); !ok {
					return refuse("Không có hợp đồng vay này.")
				}
				return nil
			}
			return checkRepayment(contracts, rp.ContractID, amount)
		},
		func(saved Repayment) error {
			return s.core.RecordAudit(r.Context(), userCaller(r), auditOpRepaid, "loan:"+saved.ContractID,
				map[string]any{"repayment_id": saved.ID, "amount_vnd": saved.AmountVND, "kind": saved.Kind, "paid_on": saved.PaidOn.Format(dateLayout)})
		})
	if status, msg := s.gateStatus(err); status != 0 {
		bad(status, msg)
		return
	}
	if err != nil {
		s.logf("repayment not saved: %v", err)
		bad(http.StatusBadGateway, "Chưa ghi được vào chuỗi kiểm toán nên chưa lưu khoản trả. Thử lại sau.")
		return
	}
	s.sendEvents(r.Context(), c.Htx)
	s.redirect(w, r, "/contracts")
}

// ---- joint purchases ----

type PurchasesPage struct {
	Purchases []Purchase
}

func (s *Server) purchasesPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	list, err := s.store.ListPurchases(r.Context(), c.Htx, listShown)
	if err != nil {
		s.serverError(w, "list purchases", err)
		return
	}
	s.render(w, r, status, "purchases", "Mua chung vật tư", errMsg, "", PurchasesPage{Purchases: list})
}

func (s *Server) listPurchases(w http.ResponseWriter, r *http.Request, c Claims) {
	s.purchasesPage(w, r, c, http.StatusOK, "")
}

func (s *Server) addPurchase(w http.ResponseWriter, r *http.Request, c Claims) {
	p := Purchase{ItemName: strings.TrimSpace(r.Form.Get("item_name")), Unit: strings.TrimSpace(r.Form.Get("unit")), CreatedByName: c.Name}
	if p.ItemName == "" || utf8.RuneCountInString(p.ItemName) > maxItemChars || p.Unit == "" || utf8.RuneCountInString(p.Unit) > maxUnitChars {
		s.purchasesPage(w, r, c, http.StatusUnprocessableEntity, "Tên vật tư gồm 1 đến 80 ký tự, đơn vị gồm 1 đến 20 ký tự.")
		return
	}
	id, err := s.store.CreatePurchase(r.Context(), c.Htx, p)
	if err != nil {
		s.serverError(w, "create purchase", err)
		return
	}
	s.redirect(w, r, "/purchases/"+id)
}

type PurchasePage struct {
	Purchase Purchase
	Quotes   []Quote
	Awarded  *Quote
	CanAward bool
}

func (s *Server) purchaseOf(w http.ResponseWriter, r *http.Request, c Claims) (Purchase, []Quote, bool) {
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		http.NotFound(w, r)
		return Purchase{}, nil, false
	}
	p, quotes, found, err := s.store.GetPurchase(r.Context(), c.Htx, id)
	if err != nil {
		s.serverError(w, "get purchase", err)
		return Purchase{}, nil, false
	}
	if !found {
		http.NotFound(w, r)
		return Purchase{}, nil, false
	}
	return p, quotes, true
}

func (s *Server) purchasePage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	p, quotes, ok := s.purchaseOf(w, r, c)
	if !ok {
		return
	}
	page := PurchasePage{Purchase: p, Quotes: quotes, CanAward: c.Has("manager") && p.Status == "OPEN"}
	for i := range quotes {
		if quotes[i].ID == p.AwardedQuoteID {
			page.Awarded = &quotes[i]
		}
	}
	s.render(w, r, status, "purchase", "Mua chung: "+p.ItemName, errMsg, "", page)
}

func (s *Server) showPurchase(w http.ResponseWriter, r *http.Request, c Claims) {
	s.purchasePage(w, r, c, http.StatusOK, "")
}

func (s *Server) addQuote(w http.ResponseWriter, r *http.Request, c Claims) {
	p, _, ok := s.purchaseOf(w, r, c)
	if !ok {
		return
	}
	bad := func(status int, msg string) { s.purchasePage(w, r, c, status, msg) }
	if p.Status != "OPEN" {
		bad(http.StatusConflict, "Đã chọn nhà cung cấp, không nhận thêm báo giá.")
		return
	}
	q := Quote{PurchaseID: p.ID, SupplierName: strings.TrimSpace(r.Form.Get("supplier_name")), Note: strings.TrimSpace(r.Form.Get("note")), CreatedByName: c.Name}
	price, okPrice := parseMoney(r.Form.Get("unit_price_vnd"))
	switch {
	case q.SupplierName == "" || utf8.RuneCountInString(q.SupplierName) > maxSupplierChars:
		bad(http.StatusUnprocessableEntity, "Tên nhà cung cấp gồm 1 đến 80 ký tự.")
		return
	case !okPrice:
		bad(http.StatusUnprocessableEntity, "Đơn giá là số đồng lớn hơn 0.")
		return
	case utf8.RuneCountInString(q.Note) > maxNoteChars:
		bad(http.StatusUnprocessableEntity, "Ghi chú tối đa 200 ký tự.")
		return
	}
	q.UnitPriceVND = price
	if err := s.store.AddQuote(r.Context(), c.Htx, q); err != nil {
		s.serverError(w, "add quote", err)
		return
	}
	s.redirect(w, r, "/purchases/"+p.ID)
}

func (s *Server) awardPurchase(w http.ResponseWriter, r *http.Request, c Claims) {
	p, quotes, ok := s.purchaseOf(w, r, c)
	if !ok {
		return
	}
	quoteID := r.Form.Get("quote_id")
	known := false
	for _, q := range quotes {
		known = known || q.ID == quoteID
	}
	if !known {
		s.purchasePage(w, r, c, http.StatusUnprocessableEntity, "Chọn một báo giá của đợt mua này.")
		return
	}
	done, err := s.store.AwardPurchase(r.Context(), c.Htx, p.ID, quoteID)
	if err != nil {
		s.serverError(w, "award purchase", err)
		return
	}
	if !done {
		s.purchasePage(w, r, c, http.StatusConflict, "Đợt mua đã chọn nhà cung cấp rồi.")
		return
	}
	s.redirect(w, r, "/purchases/"+p.ID)
}

// ---- deliveries ----

type DeliveriesPage struct {
	Deliveries []Delivery
	States     map[string]string
	Purchases  []Purchase // the awarded ones
	Contracts  []Contract // the ones not past due
}

func (s *Server) deliveriesPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	ctx := r.Context()
	list, err := s.store.ListDeliveries(ctx, c.Htx, listShown)
	if err != nil {
		s.serverError(w, "list deliveries", err)
		return
	}
	purchases, err := s.store.ListPurchases(ctx, c.Htx, listShown)
	if err != nil {
		s.serverError(w, "list purchases", err)
		return
	}
	contracts, err := s.store.ListContracts(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list contracts", err)
		return
	}
	page := DeliveriesPage{Deliveries: list, States: deliveryState}
	for _, p := range purchases {
		if p.Status == "AWARDED" {
			page.Purchases = append(page.Purchases, p)
		}
	}
	today := vietnamDay(s.cfg.Now())
	for _, ct := range contracts {
		if !today.After(ct.DueOn) {
			page.Contracts = append(page.Contracts, ct)
		}
	}
	s.render(w, r, status, "deliveries", "Phiếu giao vật tư", errMsg, "", page)
}

func (s *Server) listDeliveries(w http.ResponseWriter, r *http.Request, c Claims) {
	s.deliveriesPage(w, r, c, http.StatusOK, "")
}

// addDelivery writes the input given to a household on credit, at the awarded unit price, after the gates.
func (s *Server) addDelivery(w http.ResponseWriter, r *http.Request, c Claims) {
	ctx := r.Context()
	bad := func(status int, msg string) { s.deliveriesPage(w, r, c, status, msg) }
	d := Delivery{PurchaseID: r.Form.Get("purchase_id"), ContractID: r.Form.Get("contract_id"), CreatedByName: c.Name}
	qty, qtyErr := strconv.ParseInt(strings.TrimSpace(r.Form.Get("quantity")), 10, 64)
	switch {
	case !uuidPattern.MatchString(d.PurchaseID) || !uuidPattern.MatchString(d.ContractID):
		bad(http.StatusUnprocessableEntity, "Chọn đợt mua và hợp đồng vay.")
		return
	case qtyErr != nil || qty <= 0 || qty > maxQuantity:
		bad(http.StatusUnprocessableEntity, "Số lượng là số nguyên lớn hơn 0.")
		return
	}
	p, quotes, found, err := s.store.GetPurchase(ctx, c.Htx, d.PurchaseID)
	if err != nil {
		s.serverError(w, "get purchase", err)
		return
	}
	if !found || p.Status != "AWARDED" {
		bad(http.StatusUnprocessableEntity, "Chỉ giao vật tư của đợt mua đã chọn nhà cung cấp.")
		return
	}
	for _, q := range quotes {
		if q.ID == p.AwardedQuoteID {
			d.UnitPriceVND = q.UnitPriceVND
		}
	}
	if d.UnitPriceVND == 0 || qty > maxMoney/d.UnitPriceVND {
		bad(http.StatusUnprocessableEntity, "Thành tiền quá lớn.")
		return
	}
	d.Quantity, d.AmountVND = qty, qty*d.UnitPriceVND
	today := vietnamDay(s.cfg.Now())
	_, err = s.store.CreateDelivery(ctx, c.Htx, d, func(pool Pool, contracts []Contract) error {
		return checkNewDelivery(pool, contracts, d.ContractID, d.AmountVND, today)
	})
	if status, msg := s.gateStatus(err); status != 0 {
		bad(status, msg)
		return
	}
	if err != nil {
		s.serverError(w, "create delivery", err)
		return
	}
	s.redirect(w, r, "/deliveries")
}

func (s *Server) voidDelivery(w http.ResponseWriter, r *http.Request, c Claims) {
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	done, err := s.store.VoidDelivery(r.Context(), c.Htx, id)
	if err != nil {
		s.serverError(w, "void delivery", err)
		return
	}
	if !done {
		s.deliveriesPage(w, r, c, http.StatusConflict, "Chỉ huỷ được phiếu giao đang chờ xã viên xác nhận.")
		return
	}
	s.redirect(w, r, "/deliveries")
}

// ---- the member's page ----

type MinePage struct {
	Contracts []ContractRow
	Pending   []Delivery
	Confirmed []Delivery
	Known     bool
}

// ownHouseholds are the household ids the farmer's token reads in the core (only their own).
func (s *Server) ownHouseholds(r *http.Request, c Claims) (map[string]bool, bool) {
	list, known := s.households(r, c)
	mine := map[string]bool{}
	for _, h := range list {
		mine[h.ID] = true
	}
	return mine, known
}

func (s *Server) minePage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	mine, known := s.ownHouseholds(r, c)
	contracts, err := s.store.ListContracts(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list contracts", err)
		return
	}
	deliveries, err := s.store.ListDeliveries(r.Context(), c.Htx, listShown)
	if err != nil {
		s.serverError(w, "list deliveries", err)
		return
	}
	today := vietnamDay(s.cfg.Now())
	page := MinePage{Known: known}
	for _, ct := range contracts {
		if mine[ct.HouseholdID] {
			page.Contracts = append(page.Contracts, ContractRow{Contract: ct, Outstanding: ct.Outstanding(), Overdue: ct.Overdue(today)})
		}
	}
	for _, d := range deliveries {
		switch {
		case !mine[d.HouseholdID]:
		case d.Status == "PENDING":
			page.Pending = append(page.Pending, d)
		case d.Status == "CONFIRMED":
			page.Confirmed = append(page.Confirmed, d)
		}
	}
	s.render(w, r, status, "mine", "Vay và nhận vật tư của tôi", errMsg, "", page)
}

func (s *Server) mine(w http.ResponseWriter, r *http.Request, c Claims) {
	s.minePage(w, r, c, http.StatusOK, "")
}

// confirmDelivery is the member saying "I received it": the disbursement. Only the member of the contract's household
// can do it; the gates run again, and the disbursement is written to the core's audit chain before it counts.
func (s *Server) confirmDelivery(w http.ResponseWriter, r *http.Request, c Claims) {
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	mine, known := s.ownHouseholds(r, c)
	if !known {
		s.minePage(w, r, c, http.StatusBadGateway, "Chưa đọc được hộ của bạn từ lõi, nên chưa xác nhận được. Thử lại sau.")
		return
	}
	today := vietnamDay(s.cfg.Now())
	err := s.store.ConfirmDelivery(r.Context(), c.Htx, id, c.Name, s.cfg.Now(),
		func(pool Pool, contracts []Contract, d Delivery) error {
			if !mine[d.HouseholdID] {
				return errNotYours
			}
			return checkConfirm(pool, contracts, d, today)
		},
		func(d Delivery) error {
			return s.core.RecordAudit(r.Context(), userCaller(r), auditOpDisbursed, "loan:"+d.ContractID,
				map[string]any{"delivery_id": d.ID, "amount_vnd": d.AmountVND, "quantity": d.Quantity, "unit_price_vnd": d.UnitPriceVND})
		})
	switch status, msg := s.gateStatus(err); {
	case status != 0:
		s.minePage(w, r, c, status, msg)
	case errors.Is(err, errNotYours):
		s.forbidden(w)
	case errors.Is(err, errNotPending):
		s.minePage(w, r, c, http.StatusConflict, "Phiếu giao này không còn chờ xác nhận.")
	case err != nil:
		s.logf("delivery not confirmed: %v", err)
		s.minePage(w, r, c, http.StatusBadGateway, "Chưa ghi được vào chuỗi kiểm toán nên chưa giải ngân. Thử lại sau.")
	default:
		s.sendEvents(r.Context(), c.Htx)
		s.redirect(w, r, "/mine")
	}
}

var errNotYours = errors.New("the delivery is not for the caller's household")

// ---- the advances ----

type AdvanceRow struct {
	HouseholdID   string
	HouseholdName string
	OwedVND       int64
}

type AdvancesPage struct {
	Owing    []AdvanceRow
	Advances []Advance
	Names    map[string]string
}

// advancesPage shows the electricity the cooperative advanced for households and what each still owes of it.
func (s *Server) advancesPage(w http.ResponseWriter, r *http.Request, c Claims) {
	ctx := r.Context()
	balances, err := s.store.AdvanceBalances(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "advance balances", err)
		return
	}
	list, err := s.store.ListAdvances(ctx, c.Htx, listShown)
	if err != nil {
		s.serverError(w, "list advances", err)
		return
	}
	contracts, err := s.store.ListContracts(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list contracts", err)
		return
	}
	page := AdvancesPage{Advances: list, Names: map[string]string{}}
	for _, ct := range contracts {
		page.Names[ct.HouseholdID] = ct.HouseholdName
	}
	for household, owed := range balances {
		if owed > 0 {
			page.Owing = append(page.Owing, AdvanceRow{HouseholdID: household, HouseholdName: page.Names[household], OwedVND: owed})
		}
	}
	sort.Slice(page.Owing, func(i, j int) bool { return page.Owing[i].OwedVND > page.Owing[j].OwedVND })
	s.render(w, r, http.StatusOK, "advances", "Tạm ứng điện", "", "", page)
}

// resolveShortfall marks an over-offset as refunded to the member; the accountant or the manager, once.
func (s *Server) resolveShortfall(w http.ResponseWriter, r *http.Request, c Claims) {
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	done, err := s.store.ResolveShortfall(r.Context(), c.Htx, id, c.Name)
	if err != nil {
		s.serverError(w, "resolve shortfall", err)
		return
	}
	if !done {
		http.NotFound(w, r)
		return
	}
	s.redirect(w, r, "/contracts")
}
