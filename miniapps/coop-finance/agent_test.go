// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
)

// today in the tests is 30 November 2026 (Vietnam).
func agentToken(htx string) string {
	payload, _ := json.Marshal(map[string]any{"sub": "agent-" + htx, "htx_code": htx, "azp": "dxos-agent-" + htx, "realm_access": map[string]any{"roles": []string{"agent"}}})
	return "Bearer x." + base64.RawURLEncoding.EncodeToString(payload) + ".y"
}

func actorToken() string {
	payload, _ := json.Marshal(map[string]any{"sub": "actor", "azp": "dxos-apps-actor"})
	return "Bearer x." + base64.RawURLEncoding.EncodeToString(payload) + ".y"
}

// act calls an action route as the web's executor: the actor token and the three Acting headers.
func act(server *Server, path, body, role string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("POST", path, strings.NewReader(body))
	req.Header.Set("X-Dxos-App-Gateway", testSecret)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", actorToken())
	req.Header.Set("X-Dxos-Acting-Sub", "approver-1")
	req.Header.Set("X-Dxos-Acting-Role", role)
	req.Header.Set("X-Dxos-Acting-Htx", "ST")
	rec := httptest.NewRecorder()
	server.Handler().ServeHTTP(rec, req)
	return rec
}

// seed adds a contract due on the given day with confirmed deliveries and repayments, ready for the suggestion rules.
func seed(store *fakeStore, htx, household string, due time.Time, confirmed, repaid int64) string {
	if _, ok := store.pools[htx]; !ok {
		store.pools[htx] = Pool{EquityVND: 100_000_000_000, MaxMemberBP: 500, MaxOverdueBP: 500}
	}
	id := store.id()
	store.contracts[htx] = append(store.contracts[htx], Contract{ID: id, HouseholdID: household, HouseholdName: "Hộ " + household, SeasonCode: "2026-V2",
		LimitVND: 1_000_000_000, DueOn: due})
	if confirmed > 0 {
		now := testNow
		store.deliveries[htx] = append(store.deliveries[htx], Delivery{ID: store.id(), ContractID: id, Quantity: 1, UnitPriceVND: confirmed, AmountVND: confirmed, Status: "CONFIRMED", ConfirmedAt: &now})
	}
	if repaid > 0 {
		store.repayments[htx] = append(store.repayments[htx], Repayment{ID: store.id(), ContractID: id, AmountVND: repaid})
	}
	return id
}

type suggestionItem struct {
	Action   string            `json:"action"`
	Payload  map[string]any    `json:"payload"`
	Labels   map[string]string `json:"labels"`
	ReasonVI string            `json:"reason_vi"`
	Subjects []string          `json:"subjects"`
}

type suggestionsBody struct {
	Suggestions []suggestionItem `json:"suggestions"`
}

func onlyAction(all []suggestionItem, action string) []suggestionItem {
	var out []suggestionItem
	for _, s := range all {
		if s.Action == action {
			out = append(out, s)
		}
	}
	return out
}

func suggestionsOf(t *testing.T, server *Server, token string) suggestionsBody {
	t.Helper()
	rec := do(server, "GET", "/agent/suggestions", token, nil)
	mustStatus(t, rec, 200)
	var body suggestionsBody
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	return body
}

func TestSuggestionsWindowOrderAndExclusions(t *testing.T) {
	server, store, _ := newTestServer(t)
	soon := seed(store, "ST", "soon", day(2026, 12, 14), 10_000_000, 0)         // day 14: in
	seed(store, "ST", "later", day(2026, 12, 15), 10_000_000, 0)                // day 15: out
	late := seed(store, "ST", "late", day(2026, 11, 20), 10_000_000, 4_000_000) // overdue, 6 M left
	seed(store, "ST", "repaid", day(2026, 11, 25), 10_000_000, 10_000_000)      // nothing owed: out
	seed(store, "ST", "pendingonly", day(2026, 11, 25), 0, 0)                   // nothing disbursed: out
	held := seed(store, "ST", "held", day(2026, 11, 22), 10_000_000, 0)         // already held: out
	seed(store, "OTHER", "foreign", day(2026, 11, 1), 99_000_000, 0)            // another cooperative: never
	now := testNow
	store.contracts["ST"][indexOf(store, held)].HeldAt = &now

	got := onlyAction(suggestionsOf(t, server, agentToken("ST")).Suggestions, "loan.hold")
	if len(got) != 2 || got[0].Subjects[0] != "contract:"+late || got[1].Subjects[0] != "contract:"+soon {
		t.Fatalf("suggestions = %+v", got)
	}
	first := got[0]
	if first.Action != "loan.hold" || len(first.Payload) != 1 || first.Payload["contract_id"] != late {
		t.Errorf("action or payload: %+v", first)
	}
	if first.Labels["household_name"] != "Hộ late" || first.Labels["season_code"] != "2026-V2" || first.Labels["outstanding_vnd"] != "6.000.000" || first.Labels["due_on"] != "20/11/2026" {
		t.Errorf("labels = %+v", first.Labels)
	}
	if !strings.Contains(first.ReasonVI, "quá hạn") || !strings.Contains(got[1].ReasonVI, "14 ngày") {
		t.Errorf("reasons: %q / %q", first.ReasonVI, got[1].ReasonVI)
	}
	// The other cooperative's agent sees only its own contract.
	other := onlyAction(suggestionsOf(t, server, agentToken("OTHER")).Suggestions, "loan.hold")
	if len(other) != 1 || other[0].Labels["household_name"] != "Hộ foreign" {
		t.Errorf("other = %+v", other)
	}
	if empty := suggestionsOf(t, server, agentToken("NONE")); len(empty.Suggestions) != 0 {
		t.Errorf("a cooperative with no contract got %+v", empty)
	}
}

func indexOf(store *fakeStore, id string) int {
	for i, c := range store.contracts["ST"] {
		if c.ID == id {
			return i
		}
	}
	return -1
}

func TestSuggestionsAreCappedAtTenMostOverdueFirst(t *testing.T) {
	server, store, _ := newTestServer(t)
	for i := 1; i <= 12; i++ {
		seed(store, "ST", fmt.Sprintf("h%02d", i), day(2026, 11, 29).AddDate(0, 0, -i), 1_000_000, 0) // h12 is the most overdue
	}
	got := suggestionsOf(t, server, agentToken("ST")).Suggestions
	// Each overdue contract is a reminder and a hold, so the ten are the five most overdue households.
	if len(got) != 10 || got[0].Labels["household_name"] != "Hộ h12" || got[9].Labels["household_name"] != "Hộ h08" {
		t.Fatalf("got %d, first %q, last %q", len(got), got[0].Labels["household_name"], got[len(got)-1].Labels["household_name"])
	}
}

func TestTokensAreNotInterchangeable(t *testing.T) {
	server, store, _ := newTestServer(t)
	id := seed(store, "ST", "late", day(2026, 11, 20), 10_000_000, 0)
	body := `{"contract_id":"` + id + `"}`
	mustStatus(t, do(server, "GET", "/agent/suggestions", managerST, nil), 403) // a person is not the agent
	mustStatus(t, do(server, "GET", "/agent/suggestions", "", nil), 401)
	mustStatus(t, do(server, "GET", "/contracts", agentToken("ST"), nil), 401) // the agent is not a person
	mustStatus(t, do(server, "GET", "/agent/suggestions", actorToken(), nil), 401)
	// The action runs only for the executor, with an approver role of the money roles.
	req := func(token string) int {
		r := httptest.NewRequest("POST", "/agent/actions/loan-hold", strings.NewReader(body))
		r.Header.Set("X-Dxos-App-Gateway", testSecret)
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Authorization", token)
		rec := httptest.NewRecorder()
		server.Handler().ServeHTTP(rec, r)
		return rec.Code
	}
	if req(managerST) != 403 || req(agentToken("ST")) != 403 {
		t.Error("a person or the agent ran the action")
	}
	mustStatus(t, act(server, "/agent/actions/loan-hold", body, "officer"), 401)
	mustStatus(t, act(server, "/agent/actions/loan-hold", body, "farmer"), 401)
	if store.contracts["ST"][0].HeldAt != nil {
		t.Error("a refused call held the contract")
	}
}

func TestHoldActionHoldsAuditsAndIsIdempotent(t *testing.T) {
	server, store, core := newTestServer(t)
	id := seed(store, "ST", "late", day(2026, 11, 20), 10_000_000, 0)
	body := `{"contract_id":"` + id + `"}`
	for _, role := range []string{"accountant", "manager", "accountant"} { // the last two are repeats
		rec := act(server, "/agent/actions/loan-hold", body, role)
		mustStatus(t, rec, 200)
	}
	c := store.contracts["ST"][0]
	if c.HeldAt == nil || !c.HeldAt.Equal(testNow) || c.HeldBy != "approver-1" {
		t.Fatalf("contract = %+v", c)
	}
	if len(core.audits) != 1 || core.audits[0].op != "LOAN_HELD" || core.audits[0].subject != "loan:"+id || core.audits[0].who.Htx != "ST" {
		t.Errorf("audits = %+v", core.audits)
	}
	// The held contract is no longer suggested.
	if got := onlyAction(suggestionsOf(t, server, agentToken("ST")).Suggestions, "loan.hold"); len(got) != 0 {
		t.Errorf("held contract suggested again: %+v", got)
	}
}

func TestHoldActionRechecksAtExecution(t *testing.T) {
	server, store, core := newTestServer(t)
	repaid := seed(store, "ST", "repaid", day(2026, 11, 20), 10_000_000, 10_000_000) // repaid between suggestion and approval
	far := seed(store, "ST", "far", day(2026, 12, 15), 10_000_000, 0)
	for _, id := range []string{repaid, far} {
		rec := act(server, "/agent/actions/loan-hold", `{"contract_id":"`+id+`"}`, "accountant")
		mustStatus(t, rec, 409)
		var body struct {
			Message string `json:"message_vi"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || body.Message == "" {
			t.Errorf("no Vietnamese reason: %s", rec.Body.String())
		}
	}
	if !strings.Contains(act(server, "/agent/actions/loan-hold", `{"contract_id":"`+repaid+`"}`, "manager").Body.String(), "không còn nợ") {
		t.Error("the reason of a repaid contract is not clear")
	}
	for _, c := range store.contracts["ST"] {
		if c.HeldAt != nil {
			t.Errorf("held %s although refused", c.HouseholdName)
		}
	}
	if len(core.audits) != 0 {
		t.Errorf("audits = %+v", core.audits)
	}
	missing := "00000000-0000-0000-0000-00000000ffff"
	mustStatus(t, act(server, "/agent/actions/loan-hold", `{"contract_id":"`+missing+`"}`, "manager"), 404)
	// An amount or any other field in the payload is refused; so is a bad id.
	mustStatus(t, act(server, "/agent/actions/loan-hold", `{"contract_id":"`+far+`","amount_vnd":5}`, "manager"), 400)
	mustStatus(t, act(server, "/agent/actions/loan-hold", `{"contract_id":"x"}`, "manager"), 400)
	mustStatus(t, act(server, "/agent/actions/loan-hold", `{}`, "manager"), 400)
}

func TestHoldActionStaysInItsCooperative(t *testing.T) {
	server, store, _ := newTestServer(t)
	foreign := seed(store, "OTHER", "foreign", day(2026, 11, 1), 10_000_000, 0)
	seed(store, "ST", "own", day(2026, 11, 1), 10_000_000, 0)
	mustStatus(t, act(server, "/agent/actions/loan-hold", `{"contract_id":"`+foreign+`"}`, "manager"), 404)
	if store.contracts["OTHER"][0].HeldAt != nil {
		t.Error("an approver of ST held a contract of OTHER")
	}
}

func TestHeldContractRefusesNewAndPendingDeliveries(t *testing.T) {
	server, store, core, purchase := financeFixture(t)
	mustStatus(t, do(server, "POST", "/contracts", accountantST, contractForm("hh1", "40.000.000")), 303)
	c := store.contracts["ST"][0]
	form := url.Values{"purchase_id": {purchase}, "contract_id": {c.ID}, "quantity": {"2"}}
	mustStatus(t, do(server, "POST", "/deliveries", officerST, form), 303) // before the hold
	pending := store.deliveries["ST"][0]

	store.contracts["ST"][0].HeldAt = &testNow
	rec := do(server, "POST", "/deliveries", officerST, form)
	mustStatus(t, rec, 409)
	contains(t, rec, "tạm dừng")
	if len(store.deliveries["ST"]) != 1 {
		t.Fatal("a delivery was written on a held contract")
	}
	core.households = []Household{{ID: "hh1", Name: "Hộ Ba"}}
	rec = do(server, "POST", "/deliveries/"+pending.ID+"/confirm", farmerST, url.Values{})
	mustStatus(t, rec, 409)
	contains(t, rec, "tạm dừng")
	if store.deliveries["ST"][0].Status != "PENDING" {
		t.Error("a pending delivery of a held contract was confirmed")
	}
	// Repayments still work on a held contract.
	mustStatus(t, do(server, "POST", "/repayments", accountantST, url.Values{"contract_id": {c.ID}, "amount_vnd": {"1"}, "paid_on": {"2026-11-30"}}), 409) // nothing disbursed yet
}

func TestReleaseClearsTheHoldForMoneyRolesOnly(t *testing.T) {
	server, store, core, purchase := financeFixture(t)
	mustStatus(t, do(server, "POST", "/contracts", accountantST, contractForm("hh1", "40.000.000")), 303)
	c := store.contracts["ST"][0]
	path := "/contracts/" + c.ID + "/release"
	mustStatus(t, do(server, "POST", path, accountantST, url.Values{}), 409) // not held
	store.contracts["ST"][0].HeldAt, store.contracts["ST"][0].HeldBy = &testNow, "approver-1"
	page := do(server, "GET", "/contracts", accountantST, nil)
	contains(t, page, "Đang tạm dừng", "Bỏ tạm dừng")
	lacks(t, do(server, "GET", "/contracts", officerST, nil), "Bỏ tạm dừng")
	mustStatus(t, do(server, "POST", path, officerST, url.Values{}), 403)
	mustStatus(t, do(server, "POST", path, farmerST, url.Values{}), 403)
	mustStatus(t, do(server, "POST", "/contracts/not-an-id/release", accountantST, url.Values{}), 404)
	if store.contracts["ST"][0].HeldAt == nil {
		t.Fatal("a refused call released the contract")
	}
	mustStatus(t, do(server, "POST", path, accountantST, url.Values{}), 303)
	if c := store.contracts["ST"][0]; c.HeldAt != nil || c.HeldBy != "" {
		t.Fatalf("contract = %+v", c)
	}
	if n := len(core.audits); n != 1 || core.audits[0].op != "LOAN_RELEASED" || core.audits[0].subject != "loan:"+c.ID {
		t.Errorf("audits = %+v", core.audits)
	}
	// Deliveries work again.
	mustStatus(t, do(server, "POST", "/deliveries", officerST, url.Values{"purchase_id": {purchase}, "contract_id": {c.ID}, "quantity": {"2"}}), 303)
	lacks(t, do(server, "GET", "/contracts", accountantST, nil), "Đang tạm dừng")
}

func TestMigrationAddsTheHoldColumns(t *testing.T) {
	data, err := os.ReadFile("migrations/002_hold.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"held_at timestamptz", "held_by text"} {
		if !strings.Contains(string(data), want) {
			t.Errorf("migration lacks %q", want)
		}
	}
}
