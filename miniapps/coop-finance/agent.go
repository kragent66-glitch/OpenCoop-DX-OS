// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"time"
)

// The AI side of the lending book: the agent suggests holding credit on a contract that is about to default, the accountant or
// the manager approves, and the executor runs the hold. The hold only stops new deliveries; it never moves money.

const (
	maxSuggestions = 10
	riskWindowDays = 14 // a contract due within this many days (the day itself included) is at risk
	auditOpHeld    = "LOAN_HELD"
	auditOpRelease = "LOAN_RELEASED"
)

// inRiskWindow: principal is still owed and the due day is past or no later than riskWindowDays from today.
func inRiskWindow(c Contract, today time.Time) bool {
	return c.Outstanding() > 0 && !c.DueOn.After(today.AddDate(0, 0, riskWindowDays))
}

// checkHold is the rule of the action, run again under the pool lock when the approved hold executes: the amounts and the dates
// are the app's own, whatever the suggestion said.
func checkHold(c Contract, today time.Time) error {
	switch {
	case c.Outstanding() <= 0:
		return refuse("Hộ " + c.HouseholdName + " không còn nợ trên hợp đồng này (đã trả đủ), nên không cần tạm dừng.")
	case !inRiskWindow(c, today):
		return refuse("Hợp đồng của hộ " + c.HouseholdName + " chưa quá hạn và chưa tới hạn trong " + fmt.Sprint(riskWindowDays) + " ngày, nên chưa tạm dừng.")
	}
	return nil
}

type suggestion struct {
	Action   string            `json:"action"`
	Payload  map[string]any    `json:"payload"`
	Labels   map[string]string `json:"labels"`
	ReasonVI string            `json:"reason_vi"`
	Subjects []string          `json:"subjects"`
}

// suggestions is the agent's poll: at most ten unheld contracts of the agent's cooperative that owe principal and are overdue or due
// within two weeks, the most overdue first.
func (s *Server) suggestions(w http.ResponseWriter, r *http.Request, c Claims) {
	contracts, err := s.store.ListContracts(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list contracts", err)
		return
	}
	today := vietnamDay(s.cfg.Now())
	var risky []Contract
	for _, ct := range contracts {
		if ct.HeldAt == nil && inRiskWindow(ct, today) {
			risky = append(risky, ct)
		}
	}
	sort.SliceStable(risky, func(i, j int) bool { return risky[i].DueOn.Before(risky[j].DueOn) })
	if len(risky) > maxSuggestions {
		risky = risky[:maxSuggestions]
	}
	found := make([]suggestion, 0, len(risky))
	for _, ct := range risky {
		days := int(ct.DueOn.Sub(today).Hours() / 24)
		when := "tới hạn trả hôm nay"
		switch {
		case days < 0:
			when = fmt.Sprintf("đã quá hạn trả %d ngày", -days)
		case days > 0:
			when = fmt.Sprintf("còn %d ngày tới hạn trả", days)
		}
		found = append(found, suggestion{Action: "loan.hold", Payload: map[string]any{"contract_id": ct.ID},
			Labels: map[string]string{"household_name": ct.HouseholdName, "season_code": ct.SeasonCode,
				"outstanding_vnd": grouped(ct.Outstanding()), "due_on": viDay(ct.DueOn)},
			ReasonVI: fmt.Sprintf("Hộ %s (vụ %s) còn nợ %s, %s (hạn %s). Nên tạm dừng giao thêm vật tư chịu.", ct.HouseholdName, ct.SeasonCode,
				moneyText(ct.Outstanding()), when, viDay(ct.DueOn)),
			Subjects: []string{"contract:" + ct.ID}})
	}
	writeJSON(w, http.StatusOK, map[string]any{"suggestions": found})
}

func viDay(t time.Time) string { return t.Format("02/01/2006") }

// holdContract runs after a person approved the hold. The payload names the contract and nothing else; the store loads the contract
// under the pool lock, checkHold judges it again, and the hold is written with the audit entry or not at all. Running it twice
// holds once.
func (s *Server) holdContract(w http.ResponseWriter, r *http.Request, c Claims) {
	var body struct {
		ContractID string `json:"contract_id"`
	}
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if decoder.Decode(&body) != nil || !uuidPattern.MatchString(body.ContractID) {
		messageVI(w, http.StatusBadRequest, "Thiếu hoặc sai mã hợp đồng.")
		return
	}
	today := vietnamDay(s.cfg.Now())
	var auditErr error
	err := s.store.HoldContract(r.Context(), c.Htx, body.ContractID, c.Sub, s.cfg.Now(),
		func(ct Contract) error { return checkHold(ct, today) },
		func(ct Contract) error {
			auditErr = s.core.RecordAudit(r.Context(), Caller{Htx: c.Htx}, auditOpHeld, "loan:"+ct.ID,
				map[string]any{"approved_by_sub": c.Sub, "outstanding_vnd": ct.Outstanding()}) // ids, not names
			return auditErr
		})
	if status, msg := s.gateStatus(err); status != 0 {
		messageVI(w, status, msg)
		return
	}
	switch {
	case errors.Is(err, errNoContract):
		messageVI(w, http.StatusNotFound, "Không có hợp đồng vay này trong HTX.")
	case auditErr != nil:
		s.logf("hold not recorded: %v", auditErr)
		messageVI(w, http.StatusBadGateway, "Chưa ghi được vào chuỗi kiểm toán nên chưa tạm dừng. Thử lại sau.")
	case err != nil:
		s.serverError(w, "hold contract", err)
	default:
		writeJSON(w, http.StatusOK, map[string]any{"held": true})
	}
}

// releaseContract lifts a hold by hand: the manager or the accountant, on the contracts page.
func (s *Server) releaseContract(w http.ResponseWriter, r *http.Request, c Claims) {
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	var auditErr error
	err := s.store.ReleaseContract(r.Context(), c.Htx, id, func(ct Contract) error {
		auditErr = s.core.RecordAudit(r.Context(), userCaller(r), auditOpRelease, "loan:"+ct.ID, map[string]any{"released_by_sub": c.Sub})
		return auditErr
	})
	if status, msg := s.gateStatus(err); status != 0 {
		s.contractsPage(w, r, c, status, msg)
		return
	}
	switch {
	case errors.Is(err, errNoContract):
		http.NotFound(w, r)
	case errors.Is(err, errNotHeld):
		s.contractsPage(w, r, c, http.StatusConflict, "Hợp đồng này không đang tạm dừng.")
	case auditErr != nil:
		s.logf("release not recorded: %v", auditErr)
		s.contractsPage(w, r, c, http.StatusBadGateway, "Chưa ghi được vào chuỗi kiểm toán nên chưa bỏ tạm dừng. Thử lại sau.")
	case err != nil:
		s.serverError(w, "release contract", err)
	default:
		s.redirect(w, r, "/contracts")
	}
}
