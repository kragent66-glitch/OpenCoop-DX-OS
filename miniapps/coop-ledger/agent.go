// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
)

const (
	maxServiceFeeVND  = 10_000_000_000 // the manifest's maximum for service_fee_vnd
	maxSuggestions    = 10
	settlementAction  = "settlement.issue"
	maxHouseholdIDLen = 80
	staleAfterDays    = 3 // a suggestion older than this is refused: the AI drafts it again (spec section 14)
)

var digestPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

type suggestion struct {
	Action   string            `json:"action"`
	Payload  map[string]any    `json:"payload"`
	Labels   map[string]string `json:"labels"`
	ReasonVI string            `json:"reason_vi"`
	Subjects []string          `json:"subjects"`
}

// LoanBalance is what coop-finance says a member owes at a day (its read loan-balance).
type LoanBalance struct {
	PrincipalVND int64 // principal outstanding
	InterestVND  int64 // interest due
	AdvancesVND  int64 // electricity the cooperative advanced, outstanding
}

// Basis is everything a settlement is computed from, and the digest that pins it: the approver sees these numbers, and
// the action computes them again and must get the same digest.
type Basis struct {
	HouseholdID   string
	HouseholdName string
	SeasonCode    string
	AsOf          time.Time
	SalesVND      int64
	ServiceFeeVND int64 // the ledger's fee; the approver may edit it, so it is not in the digest
	Loan          LoanBalance
	Finance       bool // false: coop-finance has nothing for the member, so principal and interest are 0
	Digest        string
}

func (b Basis) principalVND() int64 { return b.Loan.PrincipalVND + b.Loan.AdvancesVND }

// settlementBasis reads the postings and the loan balance and pins them in a digest. A 404 from the read means no loan
// (coop-finance missing, or no contract for the member): zeros. Any other failure is returned.
func (s *Server) settlementBasis(ctx context.Context, htx, household, season string, asOf time.Time) (Basis, bool, error) {
	postings, err := s.store.SeasonPostings(ctx, htx, household, season)
	if err != nil || len(postings) == 0 {
		return Basis{}, false, err
	}
	b := Basis{HouseholdID: household, HouseholdName: postings[0].HouseholdName, SeasonCode: season, AsOf: asOf}
	sort.Slice(postings, func(i, j int) bool { return postings[i].ID < postings[j].ID })
	var sales, fee int64
	var lines []string
	for _, p := range postings {
		if p.HouseholdName != "" {
			b.HouseholdName = p.HouseholdName
		}
		switch p.Kind {
		case "SALE":
			sales += p.AmountVND
		case "SERVICE_FEE":
			fee += p.AmountVND
		}
		lines = append(lines, fmt.Sprintf("P|%s|%s|%d", p.ID, p.Kind, p.AmountVND))
	}
	b.SalesVND, b.ServiceFeeVND = max(sales, 0), max(fee, 0)
	read, err := s.core.Read(ctx, htx, "coop-finance", "loan-balance", url.Values{"household_id": {household}, "season_code": {season}, "as_of": {asOf.Format(dateLayout)}})
	var failure *CoreError
	switch {
	case errors.As(err, &failure) && failure.Status == http.StatusNotFound:
	case err != nil:
		return Basis{}, false, err
	default:
		p, ok1 := int64Of(read["principal_outstanding_vnd"])
		i, ok2 := int64Of(read["interest_due_vnd"])
		a, ok3 := int64Of(read["advances_outstanding_vnd"])
		if !ok1 || !ok2 || !ok3 || p < 0 || i < 0 || a < 0 {
			return Basis{}, false, errBadDocument
		}
		b.Loan, b.Finance = LoanBalance{PrincipalVND: p, InterestVND: i, AdvancesVND: a}, true
	}
	sum := sha256.Sum256([]byte(fmt.Sprintf("v1|%s|%s|%s\n%s\nL|%d|%d|%d", household, season, asOf.Format(dateLayout), strings.Join(lines, "\n"),
		b.Loan.PrincipalVND, b.Loan.InterestVND, b.Loan.AdvancesVND)))
	b.Digest = hex.EncodeToString(sum[:])
	return b, true, nil
}

// suggestSettlements is GET /agent/suggestions: the (member, season) pairs of seasons that ended, with postings and no settlement
// yet. The htx_code of the agent's token scopes the query. The amounts here are labels; the action computes them again and
// compares the digest. The call also sends the events the plugin could not send before.
func (s *Server) suggestSettlements(w http.ResponseWriter, r *http.Request, c Claims) {
	s.sendEvents(r.Context(), c.Htx)
	today := vietnamDay(s.cfg.Now())
	pairs, err := s.store.SeasonCandidates(r.Context(), c.Htx, today, maxSuggestions)
	if err != nil {
		s.serverError(w, "season candidates", err)
		return
	}
	found := make([]suggestion, 0, len(pairs))
	for _, p := range pairs {
		b, ok, err := s.settlementBasis(r.Context(), c.Htx, p.HouseholdID, p.SeasonCode, today)
		if err != nil { // without the loan balance the numbers would be wrong: leave this pair for the next run
			s.logf("suggest %s %s: %v", p.HouseholdID, p.SeasonCode, err)
			continue
		}
		if !ok {
			continue
		}
		found = append(found, s.suggestionOf(b))
	}
	writeJSON(w, http.StatusOK, map[string]any{"suggestions": found})
}

func (s *Server) suggestionOf(b Basis) suggestion {
	net := grouped(SettlementNet(b.SalesVND, b.principalVND(), b.Loan.InterestVND, b.ServiceFeeVND))
	name := b.HouseholdName
	if name == "" {
		name = b.HouseholdID
	}
	note := "Dư nợ và lãi đọc từ ứng dụng cho vay đến ngày " + b.AsOf.Format("02/01/2006") + "."
	if !b.Finance {
		note = "Không có số liệu vay của thành viên này (chưa cài ứng dụng cho vay hoặc không có hợp đồng): nợ gốc và lãi tính 0."
	}
	return suggestion{Action: settlementAction,
		Payload: map[string]any{"household_id": b.HouseholdID, "season_code": b.SeasonCode, "service_fee_vnd": b.ServiceFeeVND, "basis_digest": b.Digest, "as_of": b.AsOf.Format(dateLayout)},
		Labels: map[string]string{"household_name": name, "season_code": b.SeasonCode, "sales_vnd": grouped(b.SalesVND), "principal_vnd": grouped(b.principalVND()),
			"advances_vnd": grouped(b.Loan.AdvancesVND), "interest_vnd": grouped(b.Loan.InterestVND), "service_fee_vnd": grouped(b.ServiceFeeVND), "net_vnd": net,
			"as_of": b.AsOf.Format("02/01/2006"), "finance_note": note},
		ReasonVI: name + " có bút toán vụ " + b.SeasonCode + " (đã kết thúc) nhưng chưa có bảng quyết toán; thực lĩnh dự kiến " + net + " đồng. " + note,
		Subjects: []string{"household:" + b.HouseholdID}}
}

// issueSettlement is POST /agent/actions/settlement-issue, run after an accountant or manager approved the proposal. It takes
// no amount from the payload but the fee the approver may edit: sales, loan balance and the digest are computed again, and a
// digest that differs means the numbers changed since the approver looked (the AI drafts it again). The settlement is written
// as ISSUED with its audit event, its offset postings and its event in one transaction.
func (s *Server) issueSettlement(w http.ResponseWriter, r *http.Request, c Claims) {
	var body struct {
		HouseholdID   string `json:"household_id"`
		SeasonCode    string `json:"season_code"`
		ServiceFeeVND *int64 `json:"service_fee_vnd"` // a fraction, a string or a missing value fails the decode or the check below
		BasisDigest   string `json:"basis_digest"`
		AsOf          string `json:"as_of"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, maxFormBody)).Decode(&body) != nil || body.HouseholdID == "" ||
		len(body.HouseholdID) > maxHouseholdIDLen || !seasonPattern.MatchString(body.SeasonCode) {
		messageVI(w, http.StatusBadRequest, "Thiếu hoặc sai mã thành viên hoặc mã vụ.")
		return
	}
	if body.ServiceFeeVND == nil || *body.ServiceFeeVND < 0 || *body.ServiceFeeVND > maxServiceFeeVND {
		messageVI(w, http.StatusBadRequest, "Phí dịch vụ là số đồng nguyên, từ 0 đến 10.000.000.000.")
		return
	}
	asOf, okAsOf := parseDay(body.AsOf)
	if !digestPattern.MatchString(body.BasisDigest) || !okAsOf {
		messageVI(w, http.StatusBadRequest, "Đề xuất thiếu mã số liệu hoặc ngày đề xuất.")
		return
	}
	today := vietnamDay(s.cfg.Now())
	existing, found, err := s.store.FindSettlement(r.Context(), c.Htx, body.HouseholdID, body.SeasonCode)
	if err != nil {
		s.serverError(w, "find settlement", err)
		return
	}
	if found {
		s.answerExisting(w, existing)
		return
	}
	if asOf.After(today) || today.Sub(asOf) > staleAfterDays*24*time.Hour {
		messageVI(w, http.StatusConflict, "Đề xuất đã quá 3 ngày, AI sẽ soạn lại.")
		return
	}
	b, ok, err := s.settlementBasis(r.Context(), c.Htx, body.HouseholdID, body.SeasonCode, asOf)
	if err != nil {
		s.logf("settlement basis: %v", err)
		messageVI(w, http.StatusBadGateway, "Chưa đọc được dư nợ từ ứng dụng cho vay. Thử lại sau.")
		return
	}
	if !ok {
		messageVI(w, http.StatusNotFound, "Thành viên này chưa có bút toán nội bộ nào trong vụ "+body.SeasonCode+" của HTX, nên chưa phát hành được quyết toán.")
		return
	}
	if subtle.ConstantTimeCompare([]byte(b.Digest), []byte(body.BasisDigest)) != 1 {
		messageVI(w, http.StatusConflict, "Số liệu đã thay đổi, AI sẽ soạn lại.")
		return
	}
	st := Settlement{HouseholdID: b.HouseholdID, HouseholdName: b.HouseholdName, SeasonCode: b.SeasonCode, SalesVND: b.SalesVND, PrincipalVND: b.principalVND(),
		AdvancesVND: b.Loan.AdvancesVND, InterestVND: b.Loan.InterestVND, ServiceFeeVND: *body.ServiceFeeVND, CreatedByName: "Trợ lý AI (duyệt: " + c.Sub + ")"}
	if st.HouseholdName == "" {
		st.HouseholdName = st.HouseholdID
	}
	st.NetVND = SettlementNet(st.SalesVND, st.PrincipalVND, st.InterestVND, st.ServiceFeeVND)
	var auditErr error
	issued, created, err := s.store.CreateIssuedSettlement(r.Context(), c.Htx, st, today, func(id string) (IssueExtras, error) {
		auditErr = s.core.RecordAudit(r.Context(), Caller{Htx: c.Htx}, auditOpSettlement, "settlement:"+id, map[string]any{"issued_on": today.Format(dateLayout),
			"via": settlementAction, "approved_by": c.Sub, "approver_role": c.Roles[0], "basis_digest": b.Digest, "as_of": b.AsOf.Format(dateLayout)})
		return issueExtras(id, st, today), auditErr
	})
	if auditErr != nil {
		s.logf("settlement not issued, the audit event failed: %v", auditErr)
		messageVI(w, http.StatusBadGateway, "Chưa ghi được vào chuỗi kiểm toán nên chưa phát hành. Thử lại sau.")
		return
	}
	if err != nil {
		s.serverError(w, "issue settlement (action)", err)
		return
	}
	if !created { // a second approval raced this one: the first row stands
		if existing, found, err = s.store.FindSettlement(r.Context(), c.Htx, body.HouseholdID, body.SeasonCode); err == nil && found {
			s.answerExisting(w, existing)
			return
		}
		s.serverError(w, "find settlement after a race", err)
		return
	}
	s.sendEvents(r.Context(), c.Htx)
	writeJSON(w, http.StatusOK, map[string]any{"settlement_id": issued.ID, "status": issued.Status, "created": true})
}

// answerExisting: a settlement already there, in any status, is never touched. A draft the accountant made by hand is refused
// and named, so the accountant goes on with the manual steps.
func (s *Server) answerExisting(w http.ResponseWriter, st Settlement) {
	if st.Status == "DRAFT" {
		messageVI(w, http.StatusConflict, "Đã có bảng quyết toán nháp của thành viên này trong vụ "+st.SeasonCode+" (mã "+st.ID+"). Phát hành bảng nháp đó ở trang Quyết toán vụ.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"settlement_id": st.ID, "status": st.Status, "created": false})
}

// issueExtras are the offset postings (negative, one per part of the debt the settlement takes off the net) and the event.
func issueExtras(id string, st Settlement, on time.Time) IssueExtras {
	var out IssueExtras
	for _, part := range []struct {
		name   string
		amount int64
		label  string
	}{{"principal", st.PrincipalVND - st.AdvancesVND, "nợ gốc vay"}, {"interest", st.InterestVND, "lãi"}, {"advances", st.AdvancesVND, "tạm ứng điện"}} {
		if part.amount <= 0 {
			continue
		}
		out.Offsets = append(out.Offsets, Posting{PostedOn: on, Scope: "INTERNAL", Kind: "SETTLEMENT_OFFSET", HouseholdID: st.HouseholdID, HouseholdName: st.HouseholdName,
			SeasonCode: st.SeasonCode, AmountVND: -part.amount, SourceApp: "coop-ledger", SourceRef: "settlement:" + id + ":offset-" + part.name,
			Note: "Bù trừ " + part.label + " trong quyết toán vụ " + st.SeasonCode, CreatedByName: "Tự động: quyết toán"})
	}
	out.Event = OutEvent{Topic: topicSettlementIssued, Subject: "settlement:" + id + ":issued",
		Payload: map[string]any{"settlement_id": id, "household_id": st.HouseholdID, "season_code": st.SeasonCode}}
	return out
}
