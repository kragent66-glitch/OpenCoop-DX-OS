// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"errors"
	"net/http"
)

const (
	maxPrincipalVND   = 10_000_000_000 // the manifest's maximum for principal_vnd
	maxSuggestions    = 10
	settlementAction  = "settlement.draft"
	maxHouseholdIDLen = 80
)

type suggestion struct {
	Action   string            `json:"action"`
	Payload  map[string]any    `json:"payload"`
	Labels   map[string]string `json:"labels"`
	ReasonVI string            `json:"reason_vi"`
	Subjects []string          `json:"subjects"`
}

// suggestSettlements is GET /agent/suggestions: the (member, season) pairs with internal postings and no settlement yet. The htx_code of
// the agent's token scopes the query. The amounts here are only labels; the action recomputes them.
func (s *Server) suggestSettlements(w http.ResponseWriter, r *http.Request, c Claims) {
	pairs, err := s.store.SeasonCandidates(r.Context(), c.Htx, maxSuggestions)
	if err != nil {
		s.serverError(w, "season candidates", err)
		return
	}
	found := make([]suggestion, 0, len(pairs))
	for _, p := range pairs {
		net := moneyGrouped(SettlementNet(p.SalesVND, 0, p.InterestVND, p.ServiceFeeVND))
		found = append(found, suggestion{Action: settlementAction,
			Payload: map[string]any{"household_id": p.HouseholdID, "season_code": p.SeasonCode, "principal_vnd": 0},
			Labels: map[string]string{"household_name": p.HouseholdName, "season_code": p.SeasonCode, "net_vnd": net, "sales_vnd": grouped(p.SalesVND),
				"interest_vnd": grouped(p.InterestVND), "service_fee_vnd": grouped(p.ServiceFeeVND), "principal_note": "Kế toán nhập nợ gốc từ Sổ vay trước khi duyệt"},
			ReasonVI: p.HouseholdName + " có bút toán nội bộ vụ " + p.SeasonCode + " nhưng chưa có bảng quyết toán; thực lĩnh dự kiến " + net + " đồng.",
			Subjects: []string{"household:" + p.HouseholdID}})
	}
	writeJSON(w, http.StatusOK, map[string]any{"suggestions": found})
}

func moneyGrouped(n int64) string { return grouped(n) }

// draftSettlement is POST /agent/actions/settlement-draft, run after an accountant or manager approved the proposal. Sales, interest and
// fee are summed again from the postings now, never taken from the payload; the only amount it takes is the principal the approver
// typed (the ledger has no kind for it). A settlement that already exists, in any status, is returned untouched.
func (s *Server) draftSettlement(w http.ResponseWriter, r *http.Request, c Claims) {
	var body struct {
		HouseholdID  string `json:"household_id"`
		SeasonCode   string `json:"season_code"`
		PrincipalVND *int64 `json:"principal_vnd"` // a fraction, a string or a missing value fails the decode or the check below
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, maxFormBody)).Decode(&body) != nil || body.HouseholdID == "" ||
		len(body.HouseholdID) > maxHouseholdIDLen || !seasonPattern.MatchString(body.SeasonCode) {
		messageVI(w, http.StatusBadRequest, "Thiếu hoặc sai mã thành viên hoặc mã vụ.")
		return
	}
	if body.PrincipalVND == nil || *body.PrincipalVND < 0 || *body.PrincipalVND > maxPrincipalVND {
		messageVI(w, http.StatusBadRequest, "Nợ gốc là số đồng nguyên, từ 0 đến 10.000.000.000.")
		return
	}
	answer := func(st Settlement, created bool) {
		writeJSON(w, http.StatusOK, map[string]any{"settlement_id": st.ID, "status": st.Status, "created": created})
	}
	existing, found, err := s.store.FindSettlement(r.Context(), c.Htx, body.HouseholdID, body.SeasonCode)
	if err != nil {
		s.serverError(w, "find settlement", err)
		return
	}
	if found {
		answer(existing, false)
		return
	}
	t, found, err := s.store.SeasonTotals(r.Context(), c.Htx, body.HouseholdID, body.SeasonCode)
	if err != nil {
		s.serverError(w, "season totals", err)
		return
	}
	if !found {
		messageVI(w, http.StatusNotFound, "Thành viên này chưa có bút toán nội bộ nào trong vụ "+body.SeasonCode+" của HTX, nên chưa soạn được quyết toán.")
		return
	}
	st := Settlement{HouseholdID: t.HouseholdID, HouseholdName: t.HouseholdName, SeasonCode: t.SeasonCode, SalesVND: t.SalesVND,
		InterestVND: t.InterestVND, ServiceFeeVND: t.ServiceFeeVND, CreatedByName: "Trợ lý AI (duyệt: " + c.Sub + ")"}
	st.PrincipalVND = *body.PrincipalVND
	st.NetVND = SettlementNet(st.SalesVND, st.PrincipalVND, st.InterestVND, st.ServiceFeeVND)
	id, err := s.store.CreateSettlement(r.Context(), c.Htx, st)
	if errors.Is(err, errDuplicate) { // a second approval raced this one: the first row stands
		if existing, found, err = s.store.FindSettlement(r.Context(), c.Htx, body.HouseholdID, body.SeasonCode); err == nil && found {
			answer(existing, false)
			return
		}
	}
	if err != nil {
		s.serverError(w, "create settlement (action)", err)
		return
	}
	st.ID, st.Status = id, "DRAFT"
	answer(st, true)
}
