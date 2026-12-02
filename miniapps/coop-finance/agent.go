// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"slices"
	"sort"
	"strings"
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

// riskNote gathers the signals that point at one contract, so the accountant gets one reminder with every reason on it.
type riskNote struct {
	contract Contract
	severity int
	reasons  []string
	subjects []string
}

type ranked struct {
	severity int
	sug      suggestion
}

// nearCapPercent is where the cap signals start: a household or the fund is at 80 % of its cap or above.
const nearCapPercent = 80

// suggestions is the agent's poll, every 30 minutes. It sends the events still waiting, then looks at four signals of the
// cooperative's lending book and suggests at most ten actions, the most severe first, each with the figures and the documents it rests on:
//
//  1. a contract that still owes and is overdue, or due within two weeks: loan.remind, and loan.hold when it is not held yet;
//  2. a household whose debt, deliveries waiting for confirmation and electricity advances reach 80 % of the member cap: loan.remind;
//  3. the fund's overdue debt at 80 % of the overdue cap: loan.remind on the largest overdue contract;
//  4. a household that owes electricity advances: loan.remind on its contract.
func (s *Server) suggestions(w http.ResponseWriter, r *http.Request, c Claims) {
	ctx := r.Context()
	s.sendEvents(ctx, c.Htx)
	contracts, err := s.store.ListContracts(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list contracts", err)
		return
	}
	pool, hasPool, err := s.store.GetPool(ctx, c.Htx)
	if err == nil {
		var owed map[string]int64
		var deliveries []Delivery
		var advances []Advance
		if owed, err = s.store.AdvanceBalances(ctx, c.Htx); err == nil {
			if deliveries, err = s.store.ListDeliveries(ctx, c.Htx, listShown); err == nil {
				advances, err = s.store.ListAdvances(ctx, c.Htx, listShown)
			}
		}
		if err == nil {
			writeJSON(w, http.StatusOK, map[string]any{"suggestions": riskSuggestions(contracts, pool, hasPool, owed, deliveries, advances, vietnamDay(s.cfg.Now()))})
			return
		}
	}
	s.serverError(w, "read the lending book", err)
}

func riskSuggestions(contracts []Contract, pool Pool, hasPool bool, owed map[string]int64, deliveries []Delivery, advances []Advance, today time.Time) []suggestion {
	notes := map[string]*riskNote{}
	var order []string
	add := func(ct Contract, severity int, reason string, subjects []string) {
		n := notes[ct.ID]
		if n == nil {
			n = &riskNote{contract: ct}
			notes[ct.ID] = n
			order = append(order, ct.ID)
		}
		n.severity = max(n.severity, severity)
		n.reasons = append(n.reasons, reason)
		for _, subject := range subjects {
			if !slices.Contains(n.subjects, subject) {
				n.subjects = append(n.subjects, subject)
			}
		}
	}
	deliverySubjects := func(contractID string) []string {
		var out []string
		for _, d := range deliveries { // newest first
			if d.ContractID == contractID && d.Status == "CONFIRMED" && len(out) < 3 {
				out = append(out, "delivery:"+d.ID)
			}
		}
		return out
	}
	// biggest is the household's contract that owes the most principal (the latest due when none does).
	biggest := func(household string) (Contract, bool) {
		var best Contract
		found := false
		for _, ct := range contracts {
			if ct.HouseholdID == household && (!found || ct.Outstanding() > best.Outstanding()) {
				best, found = ct, true
			}
		}
		return best, found
	}

	var holds []ranked
	for _, ct := range contracts {
		if !inRiskWindow(ct, today) {
			continue
		}
		days := int(ct.DueOn.Sub(today).Hours() / 24)
		when := "tới hạn trả hôm nay"
		switch {
		case days < 0:
			when = fmt.Sprintf("đã quá hạn trả %d ngày", -days)
		case days > 0:
			when = fmt.Sprintf("còn %d ngày tới hạn trả", days)
		}
		severity := 1_000_000 - days
		add(ct, severity, fmt.Sprintf("Hợp đồng còn nợ %s, %s (hạn %s).", moneyText(ct.Outstanding()), when, viDay(ct.DueOn)), deliverySubjects(ct.ID))
		if ct.HeldAt == nil {
			holds = append(holds, ranked{severity, suggestion{Action: "loan.hold", Payload: map[string]any{"contract_id": ct.ID}, Labels: contractLabels(ct, 0),
				ReasonVI: fmt.Sprintf("Hộ %s (vụ %s) còn nợ %s, %s (hạn %s). Nên tạm dừng giao thêm vật tư chịu.", ct.HouseholdName, ct.SeasonCode,
					moneyText(ct.Outstanding()), when, viDay(ct.DueOn)), Subjects: []string{"contract:" + ct.ID}}})
		}
	}

	if hasPool {
		if cap := MemberCap(pool); cap > 0 {
			seen := map[string]bool{}
			for _, ct := range contracts {
				if seen[ct.HouseholdID] {
					continue
				}
				seen[ct.HouseholdID] = true
				load := committed(contracts, ct.HouseholdID) + owed[ct.HouseholdID]
				pick, _ := biggest(ct.HouseholdID)
				if load*100 >= cap*nearCapPercent && pick.Outstanding()+owed[ct.HouseholdID] > 0 {
					add(pick, 500_000+int(load*100/cap), fmt.Sprintf("Dư nợ, phiếu giao chờ nhận và tạm ứng điện của hộ là %s, bằng %d %% trần cho vay mỗi thành viên (%s).",
						moneyText(load), load*100/cap, moneyText(cap)), deliverySubjects(pick.ID))
				}
			}
		}
		if e := exposure(contracts, today); e.Outstanding > 0 && overdueNearCap(e, pool.MaxOverdueBP) {
			var worst Contract
			for _, ct := range contracts {
				if ct.Overdue(today) && ct.Outstanding() > worst.Outstanding() {
					worst = ct
				}
			}
			if worst.ID != "" {
				add(worst, 400_000, fmt.Sprintf("Nợ quá hạn cả quỹ là %s trên tổng dư nợ %s (%s), sát trần nợ quá hạn %s.",
					moneyText(e.Overdue), moneyText(e.Outstanding), bpText(int(e.Overdue*10000/e.Outstanding)), bpText(pool.MaxOverdueBP)), deliverySubjects(worst.ID))
			}
		}
	}
	households := make([]string, 0, len(owed))
	for household := range owed {
		households = append(households, household)
	}
	sort.Strings(households) // a fixed order, so equal severities always rank the same
	for _, household := range households {
		amount := owed[household]
		if amount <= 0 {
			continue
		}
		pick, found := biggest(household)
		if !found {
			continue // no contract to remind on: the advance waits for one
		}
		var docs []string
		for _, a := range advances {
			if a.HouseholdID == household && len(docs) < 3 {
				docs = append(docs, "lighting:"+a.LightingID)
			}
		}
		add(pick, 300_000+int(min(amount/1000, 99_999)), fmt.Sprintf("Hộ còn nợ tạm ứng điện %s.", moneyText(amount)), docs)
	}

	var all []ranked
	for _, id := range order {
		n := notes[id]
		debt := n.contract.Outstanding() + owed[n.contract.HouseholdID]
		reason := fmt.Sprintf("Hộ %s (vụ %s): %s Nên nhắc thu hồi nợ.", n.contract.HouseholdName, n.contract.SeasonCode, strings.Join(n.reasons, " "))
		all = append(all, ranked{n.severity, suggestion{Action: "loan.remind", Payload: map[string]any{"contract_id": n.contract.ID},
			Labels: contractLabels(n.contract, debt), ReasonVI: reason, Subjects: append([]string{"contract:" + n.contract.ID}, n.subjects...)}})
	}
	all = append(all, holds...)
	sort.SliceStable(all, func(i, j int) bool { return all[i].severity > all[j].severity })
	if len(all) > maxSuggestions {
		all = all[:maxSuggestions]
	}
	out := make([]suggestion, 0, len(all))
	for _, item := range all {
		out = append(out, item.sug)
	}
	return out
}

// overdueNearCap: overdue debt is at least 80 % of the overdue cap, that is Overdue/Outstanding >= MaxOverdueBP x 80 / 10000 / 100.
// big.Int, since Outstanding x basis points x 80 passes int64 for a debt of a few 10^15 dong.
func overdueNearCap(e Exposure, maxOverdueBP int) bool {
	if e.Outstanding <= 0 {
		return false
	}
	left := new(big.Int).Mul(big.NewInt(e.Overdue), big.NewInt(10000*100))
	right := new(big.Int).Mul(big.NewInt(e.Outstanding), big.NewInt(int64(maxOverdueBP)*nearCapPercent))
	return left.Cmp(right) >= 0
}

// contractLabels fills the preview of an action; debt 0 means the contract's own principal.
func contractLabels(ct Contract, debt int64) map[string]string {
	if debt == 0 {
		debt = ct.Outstanding()
	}
	return map[string]string{"household_name": ct.HouseholdName, "season_code": ct.SeasonCode, "outstanding_vnd": grouped(debt), "due_on": viDay(ct.DueOn)}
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
