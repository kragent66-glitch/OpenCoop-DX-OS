// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"
)

// relay calls an event or read route as the core's relay does: the actor token, X-Dxos-Htx and, for an event, X-Dxos-Event-Id.
func relay(server *Server, method, path, htx, eventID, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("X-Dxos-App-Gateway", testSecret)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", actorToken())
	req.Header.Set("X-Dxos-Htx", htx)
	if eventID != "" {
		req.Header.Set("X-Dxos-Event-Id", eventID)
	}
	rec := httptest.NewRecorder()
	server.Handler().ServeHTTP(rec, req)
	return rec
}

func eventBody(id int, htx, topic string, payload map[string]any) string {
	// The web relay sends the outbox id as a decimal string (core.outbox.id is bigint), as in production.
	raw, _ := json.Marshal(map[string]any{"id": strconv.Itoa(id), "occurred_at": "2026-11-30T03:00:00Z", "htx_code": htx, "topic": topic, "subject": "s", "payload": payload})
	return string(raw)
}

// loanWorld is a contract with one confirmed delivery of 10 M on 1 January 2026 at 12 % a year.
func loanWorld(t *testing.T) (*Server, *fakeStore, *fakeCore, string) {
	server, store, core := newTestServer(t)
	store.pools["ST"] = Pool{EquityVND: 100_000_000_000, MaxMemberBP: 500, MaxOverdueBP: 500}
	id := store.id()
	store.contracts["ST"] = append(store.contracts["ST"], Contract{ID: id, HouseholdID: "hh1", HouseholdName: "Hộ Ba", SeasonCode: "V1", LimitVND: 1_000_000_000,
		InterestBP: 1200, DueOn: day(2026, 12, 31), MemberUserID: "kc-ba"})
	confirmed := at(2026, 1, 1)
	store.deliveries["ST"] = append(store.deliveries["ST"], Delivery{ID: store.id(), ContractID: id, Quantity: 5, UnitPriceVND: 2_000_000, AmountVND: 10_000_000, Status: "CONFIRMED", ConfirmedAt: &confirmed})
	return server, store, core, id
}

func TestDisbursementAndRepaymentEmitOneEventEachAndOffsetsNone(t *testing.T) {
	server, store, core := newTestServer(t)
	store.pools["ST"] = Pool{EquityVND: 100_000_000_000, MaxMemberBP: 500, MaxOverdueBP: 500}
	core.households = []Household{{ID: "hh1", Name: "Hộ Ba"}}
	contractID := store.id()
	store.contracts["ST"] = []Contract{{ID: contractID, HouseholdID: "hh1", HouseholdName: "Hộ Ba", SeasonCode: "V1", LimitVND: 50_000_000, DueOn: day(2026, 12, 31)}}
	delivery := store.id()
	store.deliveries["ST"] = []Delivery{{ID: delivery, ContractID: contractID, Quantity: 3, UnitPriceVND: 1_000_000, AmountVND: 3_000_000, Status: "PENDING"}}
	farmer := userToken("u3", "Ba", "ST", "farmer")
	mustStatus(t, do(server, "POST", "/deliveries/"+delivery+"/confirm", farmer, url.Values{}), 303)
	mustStatus(t, do(server, "POST", "/deliveries/"+delivery+"/confirm", farmer, url.Values{}), 409) // confirmed once only
	if len(core.emitted) != 1 || core.emitted[0].topic != "loan.disbursed" || core.emitted[0].subject != "delivery:"+delivery+":confirmed" {
		t.Fatalf("emitted = %+v", core.emitted)
	}
	p := core.emitted[0].payload
	if p["delivery_id"] != delivery || p["contract_id"] != contractID || p["household_id"] != "hh1" || p["season_code"] != "V1" || p["quantity"] != int64(3) || len(p) != 5 {
		t.Errorf("payload = %+v (ids and a quantity only, no money)", p)
	}
	form := url.Values{"contract_id": {contractID}, "amount_vnd": {"1.000.000"}, "paid_on": {"2026-11-30"}}
	mustStatus(t, do(server, "POST", "/repayments", accountantST, form), 303)
	if len(core.emitted) != 2 || core.emitted[1].topic != "loan.repaid" || !strings.HasPrefix(core.emitted[1].subject, "repayment:") || len(core.emitted[1].payload) != 4 {
		t.Fatalf("emitted = %+v", core.emitted)
	}
	// An offset is written by the receiver and announces nothing.
	before := len(store.events["ST"])
	store.ReceiveEvent(context.Background(), "ST", 9, topicSettlementIssued, EventEffect{Offset: &SettlementOffset{SettlementID: "s1", HouseholdID: "hh1", SeasonCode: "V1",
		IssuedOn: day(2026, 11, 30), Offset: Offset{PrincipalVND: 2_000_000}}}, func(Repayment, Offset) error { return nil })
	if len(store.events["ST"]) != before {
		t.Error("an offset announced a loan.repaid")
	}
}

func TestAnEventTheCoreRefusesWaitsForTheNextPoll(t *testing.T) {
	server, store, core := newTestServer(t)
	store.enqueue("ST", topicLoanRepaid, "repayment:1", map[string]any{"repayment_id": "1"})
	core.failEmit = &CoreError{Status: 503}
	mustStatus(t, do(server, "GET", "/agent/suggestions", agentToken("ST"), nil), 200)
	if len(core.emitted) != 0 || len(store.sentEvents) != 0 {
		t.Fatal("sent although the core was down")
	}
	core.failEmit = nil
	mustStatus(t, do(server, "GET", "/agent/suggestions", agentToken("ST"), nil), 200)
	if len(core.emitted) != 1 {
		t.Fatalf("emitted = %+v", core.emitted)
	}
}

func TestLightingReceiverWritesOneAdvanceAndIsIdempotent(t *testing.T) {
	server, store, core := newTestServer(t)
	core.reads = map[string]func(url.Values) (any, error){"dragon-fruit/lighting-cost": func(q url.Values) (any, error) {
		return map[string]any{"lighting_id": q.Get("lighting_id"), "household_id": "hh1", "started_on": "2026-11-20", "kwh_consumed": 100, "cost_vnd": 450_000, "advanced_by_htx": true}, nil
	}}
	body := eventBody(7, "ST", topicLightingAdvanced, map[string]any{"lighting_id": "L1"})
	for i := 0; i < 2; i++ {
		mustStatus(t, relay(server, "POST", "/events/df-lighting", "ST", "7", body), 200)
	}
	if len(store.advances["ST"]) != 1 || store.advances["ST"][0].AmountVND != 450_000 || store.advances["ST"][0].HouseholdID != "hh1" {
		t.Fatalf("advances = %+v", store.advances)
	}
	if len(core.readCalls) != 1 || !strings.Contains(core.readCalls[0], "htx=ST") {
		t.Errorf("reads = %v (the second delivery must not read again)", core.readCalls)
	}
	// Not advanced by the cooperative, or a source that is gone: acknowledged, nothing written.
	core.reads["dragon-fruit/lighting-cost"] = func(q url.Values) (any, error) {
		return map[string]any{"household_id": "hh1", "started_on": "2026-11-20", "cost_vnd": 1, "advanced_by_htx": false}, nil
	}
	mustStatus(t, relay(server, "POST", "/events/df-lighting", "ST", "8", eventBody(8, "ST", topicLightingAdvanced, map[string]any{"lighting_id": "L2"})), 200)
	core.reads["dragon-fruit/lighting-cost"] = func(q url.Values) (any, error) { return nil, &CoreError{Status: 404} }
	mustStatus(t, relay(server, "POST", "/events/df-lighting", "ST", "9", eventBody(9, "ST", topicLightingAdvanced, map[string]any{"lighting_id": "L3"})), 200)
	if len(store.advances["ST"]) != 1 {
		t.Errorf("advances = %+v", store.advances)
	}
	// The provider failing is the outbox's cue to try again, and the event is not marked received.
	core.reads["dragon-fruit/lighting-cost"] = func(q url.Values) (any, error) { return nil, &CoreError{Status: 502} }
	mustStatus(t, relay(server, "POST", "/events/df-lighting", "ST", "10", eventBody(10, "ST", topicLightingAdvanced, map[string]any{"lighting_id": "L4"})), 502)
	if store.received["ST"][10] {
		t.Error("a failed read marked the event received")
	}
}

func TestReceiversRefuseForgedAndMismatchedCalls(t *testing.T) {
	server, store, core := newTestServer(t)
	core.reads = map[string]func(url.Values) (any, error){}
	good := eventBody(7, "ST", topicLightingAdvanced, map[string]any{"lighting_id": "L1"})
	mustStatus(t, do(server, "POST", "/events/df-lighting", managerST, nil), 403)                                   // a person
	mustStatus(t, do(server, "POST", "/events/df-lighting", agentToken("ST"), nil), 403)                            // the agent
	mustStatus(t, relay(server, "POST", "/events/df-lighting", "ST", "", good), 403)                                // no event id
	mustStatus(t, relay(server, "POST", "/events/df-lighting", "ST", "8", good), 400)                               // header and body differ
	mustStatus(t, relay(server, "POST", "/events/df-lighting", "OTHER", "7", good), 400)                            // another cooperative
	mustStatus(t, relay(server, "POST", "/events/df-lighting", "ST", "7", eventBody(7, "ST", "app.x.y", nil)), 400) // wrong topic
	mustStatus(t, act(server, "/events/df-lighting", good, "manager"), 403)                                         // an approver is not the relay
	if len(core.readCalls) != 0 || len(store.received["ST"]) != 0 {
		t.Error("a refused call read or wrote")
	}
	// The relay cannot run an action or open a page.
	mustStatus(t, relay(server, "POST", "/agent/actions/loan-hold", "ST", "", `{}`), 403)
	mustStatus(t, relay(server, "GET", "/contracts", "ST", "", ""), 401)
}

func TestSettlementReceiverOffsetsInterestPrincipalAdvancesAndNeverTwice(t *testing.T) {
	server, store, core, contractID := loanWorld(t)
	store.advances["ST"] = []Advance{{LightingID: "L1", HouseholdID: "hh1", AmountVND: 400_000, AdvancedOn: day(2026, 3, 1)}}
	core.reads = map[string]func(url.Values) (any, error){"coop-ledger/settlement-offset": func(q url.Values) (any, error) {
		return map[string]any{"settlement_id": q.Get("settlement_id"), "household_id": "hh1", "season_code": "V1", "principal_vnd": 99_000_000,
			"interest_vnd": 999_999_999, "advances_vnd": 400_000, "issued_on": "2026-04-01"}, nil // asks for more than is owed
	}}
	body := eventBody(21, "ST", topicSettlementIssued, map[string]any{"settlement_id": "S1", "household_id": "hh1", "season_code": "V1"})
	mustStatus(t, relay(server, "POST", "/events/ledger-settlement", "ST", "21", body), 200)
	mustStatus(t, relay(server, "POST", "/events/ledger-settlement", "ST", "21", body), 200) // the same delivery again
	// The same settlement under a new event id still writes one offset (source_ref).
	mustStatus(t, relay(server, "POST", "/events/ledger-settlement", "ST", "22", eventBody(22, "ST", topicSettlementIssued, map[string]any{"settlement_id": "S1"})), 200)
	if len(store.repayments["ST"]) != 1 {
		t.Fatalf("repayments = %+v", store.repayments["ST"])
	}
	r := store.repayments["ST"][0]
	// 10 M at 12 % for 90 days (1 January to 1 April) is 295.890 of interest.
	if r.Kind != kindOffset || r.InterestVND != 295_890 || r.PrincipalVND != 10_000_000 || r.AdvancesVND != 400_000 || r.AmountVND != 10_695_890 ||
		r.SourceRef != "settlement:S1:issued" || r.ContractID != contractID {
		t.Errorf("offset = %+v", r)
	}
	if len(core.audits) != 1 || core.audits[0].op != "LOAN_OFFSET" {
		t.Errorf("audits = %+v", core.audits)
	}
	for _, e := range store.events["ST"] {
		t.Errorf("an offset announced %+v", e)
	}
	// Everything is paid: the balance read is zero.
	rec := relay(server, "GET", "/internal/reads/loan-balance?household_id=hh1&season_code=V1&as_of=2026-04-01", "ST", "", "")
	mustStatus(t, rec, 200)
	var got map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &got)
	if got["principal_outstanding_vnd"] != 0.0 || got["interest_due_vnd"] != 0.0 || got["advances_outstanding_vnd"] != 0.0 || got["contract_id"] != contractID {
		t.Errorf("balance = %+v", got)
	}
}

func TestSettlementWithoutAContractOrSourceIsAcknowledged(t *testing.T) {
	server, store, core := newTestServer(t)
	core.reads = map[string]func(url.Values) (any, error){"coop-ledger/settlement-offset": func(q url.Values) (any, error) {
		return map[string]any{"household_id": "nobody", "season_code": "V1", "principal_vnd": 5, "interest_vnd": 0, "advances_vnd": 0, "issued_on": "2026-04-01"}, nil
	}}
	mustStatus(t, relay(server, "POST", "/events/ledger-settlement", "ST", "30", eventBody(30, "ST", topicSettlementIssued, map[string]any{"settlement_id": "S2"})), 200)
	core.reads["coop-ledger/settlement-offset"] = func(url.Values) (any, error) { return nil, &CoreError{Status: 404} }
	mustStatus(t, relay(server, "POST", "/events/ledger-settlement", "ST", "31", eventBody(31, "ST", topicSettlementIssued, map[string]any{"settlement_id": "S3"})), 200)
	if len(store.repayments["ST"]) != 0 || !store.received["ST"][30] || !store.received["ST"][31] {
		t.Errorf("repayments %+v, received %+v", store.repayments, store.received)
	}
}

func TestReadsAreScopedToTheCooperativeOfTheRelay(t *testing.T) {
	server, store, _, contractID := loanWorld(t)
	delivery := store.deliveries["ST"][0].ID
	rec := relay(server, "GET", "/internal/reads/disbursement?delivery_id="+delivery, "ST", "", "")
	mustStatus(t, rec, 200)
	var d map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &d)
	if d["contract_id"] != contractID || d["household_id"] != "hh1" || d["season_code"] != "V1" || d["amount_vnd"] != 10_000_000.0 || d["confirmed_at"] != "2026-01-01T03:00:00Z" || len(d) != 6 {
		t.Errorf("disbursement = %+v", d)
	}
	mustStatus(t, relay(server, "GET", "/internal/reads/disbursement?delivery_id="+delivery, "OTHER", "", ""), 404)
	mustStatus(t, relay(server, "GET", "/internal/reads/disbursement?delivery_id=x", "ST", "", ""), 400)
	store.deliveries["ST"][0].Status = "PENDING"
	mustStatus(t, relay(server, "GET", "/internal/reads/disbursement?delivery_id="+delivery, "ST", "", ""), 404)

	repayment := store.id()
	store.repayments["ST"] = []Repayment{{ID: repayment, ContractID: contractID, AmountVND: 1_000_000, PaidOn: day(2026, 2, 1)}}
	rec = relay(server, "GET", "/internal/reads/repayment?repayment_id="+repayment, "ST", "", "")
	mustStatus(t, rec, 200)
	var r map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &r)
	if r["kind"] != "PRINCIPAL" || r["amount_vnd"] != 1_000_000.0 || r["paid_on"] != "2026-02-01" || r["household_id"] != "hh1" {
		t.Errorf("repayment = %+v", r)
	}
	mustStatus(t, relay(server, "GET", "/internal/reads/repayment?repayment_id="+repayment, "OTHER", "", ""), 404)
	mustStatus(t, relay(server, "GET", "/internal/reads/loan-balance?household_id=hh1&season_code=V1&as_of=bad", "ST", "", ""), 400)
	mustStatus(t, do(server, "GET", "/internal/reads/loan-balance?household_id=hh1&season_code=V1", managerST, nil), 403)
}

func TestLoanBalanceReadHasInterestPerSpec(t *testing.T) {
	server, store, _, contractID := loanWorld(t)
	second := at(2026, 2, 1)
	store.deliveries["ST"] = append(store.deliveries["ST"], Delivery{ID: store.id(), ContractID: contractID, AmountVND: 5_000_000, Status: "CONFIRMED", ConfirmedAt: &second})
	store.repayments["ST"] = []Repayment{{ID: store.id(), ContractID: contractID, AmountVND: 12_000_000, PaidOn: day(2026, 3, 1)}}
	rec := relay(server, "GET", "/internal/reads/loan-balance?household_id=hh1&season_code=V1&as_of=2026-04-01", "ST", "", "")
	mustStatus(t, rec, 200)
	var got map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &got)
	if got["principal_outstanding_vnd"] != 3_000_000.0 || got["interest_due_vnd"] != 270_573.0 || got["as_of"] != "2026-04-01" {
		t.Errorf("balance = %+v", got)
	}
	// A household without a contract that season owes nothing, whoever asks.
	rec = relay(server, "GET", "/internal/reads/loan-balance?household_id=hh9&season_code=V1&as_of=2026-04-01", "ST", "", "")
	mustStatus(t, rec, 200)
	if !strings.Contains(rec.Body.String(), `"contract_id":""`) {
		t.Errorf("body = %s", rec.Body.String())
	}
}

func TestAdvanceRepaymentIsCappedAtWhatIsOwed(t *testing.T) {
	server, store, _, contractID := loanWorld(t)
	store.advances["ST"] = []Advance{{LightingID: "L1", HouseholdID: "hh1", AmountVND: 400_000, AdvancedOn: day(2026, 3, 1)}}
	post := func(amount string) int {
		return do(server, "POST", "/repayments", accountantST, url.Values{"contract_id": {contractID}, "kind": {"ADVANCE"}, "amount_vnd": {amount}, "paid_on": {"2026-11-30"}}).Code
	}
	if post("500.000") != 409 || post("150.000") != 303 || post("250.000") != 303 || post("1") != 409 {
		t.Fatal("advance repayments were not capped at the 400.000 owed")
	}
	if store.contracts["ST"][0].RepaidVND != 0 {
		t.Error("an advance repayment lowered the principal")
	}
	if got := store.repayments["ST"]; len(got) != 2 || got[0].Kind != kindAdvance || got[0].AdvancesVND != 150_000 {
		t.Errorf("repayments = %+v", got)
	}
}

func TestSignalsAtEightyPercentWithEvidenceAndScope(t *testing.T) {
	server, store, core := newTestServer(t)
	// Member cap 5 M (equity 100 M at 5 %); overdue cap 5 %.
	store.pools["ST"] = Pool{EquityVND: 100_000_000, MaxMemberBP: 500, MaxOverdueBP: 500}
	far := day(2027, 6, 1)
	near := seed2(store, "ST", "near", far, 4_000_000) // 80 % of the cap: signal 2
	seed2(store, "ST", "below", far, 3_999_999)        // just under: no signal
	owes := seed2(store, "ST", "owes", far, 1_000_000)
	store.advances["ST"] = []Advance{{LightingID: "L9", HouseholdID: "owes", AmountVND: 300_000, AdvancedOn: day(2026, 11, 1)}} // signal 4
	seed2(store, "OTHER", "foreign", far, 4_900_000)
	got := onlyAction(suggestionsOf(t, server, agentToken("ST")).Suggestions, "loan.remind")
	byContract := map[string]suggestionItem{}
	for _, s := range got {
		byContract[s.Payload["contract_id"].(string)] = s
	}
	if len(got) != 2 || byContract[near].ReasonVI == "" || byContract[owes].ReasonVI == "" {
		t.Fatalf("remind suggestions = %+v", got)
	}
	if !strings.Contains(byContract[near].ReasonVI, "80 %") || !strings.Contains(byContract[near].ReasonVI, "5.000.000") {
		t.Errorf("signal 2 shows no figures: %s", byContract[near].ReasonVI)
	}
	if !strings.Contains(byContract[owes].ReasonVI, "300.000") || !contains2(byContract[owes].Subjects, "lighting:L9") || !contains2(byContract[owes].Subjects, "contract:"+owes) {
		t.Errorf("signal 4: %+v", byContract[owes])
	}
	for _, s := range got {
		if s.Labels["household_name"] == "Hộ foreign" || s.Labels["household_name"] == "Hộ below" {
			t.Errorf("unexpected suggestion for %s", s.Labels["household_name"])
		}
	}
	_ = core

	// Signal 3: overdue debt at 80 % of the 5 % cap, 4 % of the outstanding. One small overdue contract against a large debt.
	server, store, _ = newTestServer(t)
	store.pools["ST"] = Pool{EquityVND: 100_000_000_000, MaxMemberBP: 500, MaxOverdueBP: 500}
	seed2(store, "ST", "big", day(2027, 6, 1), 96_000_000)
	late := seed2(store, "ST", "late", day(2026, 10, 1), 4_000_000) // 4 % of 100 M
	got = onlyAction(suggestionsOf(t, server, agentToken("ST")).Suggestions, "loan.remind")
	found := false
	for _, s := range got {
		if s.Payload["contract_id"] == late && strings.Contains(s.ReasonVI, "trần nợ quá hạn") {
			found = true
		}
	}
	if !found {
		t.Errorf("signal 3 missing: %+v", got)
	}
	store.contracts["ST"][1].DueOn = day(2027, 7, 1) // nothing overdue and nothing near: quiet
	if s := suggestionsOf(t, server, agentToken("ST")).Suggestions; len(s) != 0 {
		t.Errorf("a quiet book suggested %+v", s)
	}
}

func contains2(list []string, want string) bool {
	for _, s := range list {
		if s == want {
			return true
		}
	}
	return false
}

// seed2 adds a contract with a confirmed delivery and no repayment; it returns the contract id.
func seed2(store *fakeStore, htx, household string, due time.Time, confirmed int64) string {
	return seed(store, htx, household, due, confirmed, 0)
}

func TestRemindNotifiesTheMemberAndTheOfficersOnceADay(t *testing.T) {
	server, store, core, contractID := loanWorld(t)
	store.contracts["ST"][0].DueOn = day(2026, 11, 20)
	store.advances["ST"] = []Advance{{LightingID: "L1", HouseholdID: "hh1", AmountVND: 400_000, AdvancedOn: day(2026, 3, 1)}}
	body := `{"contract_id":"` + contractID + `"}`
	mustStatus(t, act(server, "/agent/actions/loan-remind", body, "accountant"), 200)
	if len(core.notices) != 2 || len(core.notices[0].n.Users) != 1 || core.notices[0].n.Users[0] != "kc-ba" || len(core.notices[0].n.Roles) != 0 ||
		core.notices[1].n.Roles[0] != "officer" || len(core.notices[1].n.Users) != 0 || core.notices[0].who.Htx != "ST" {
		t.Fatalf("notices = %+v", core.notices)
	}
	if !strings.Contains(core.notices[1].n.Body, "10.000.000") || !strings.Contains(core.notices[1].n.Body, "400.000") || !strings.HasPrefix(core.notices[1].n.Link, "/officer/apps/coop-finance/") {
		t.Errorf("officer notice = %+v", core.notices[1].n)
	}
	if len(core.audits) != 2 || core.audits[0].op != "LOAN_REMINDED" || core.audits[0].details["audience"] != "member" || core.audits[1].details["audience"] != "officer" {
		t.Fatalf("audits = %+v (one per audience)", core.audits)
	}
	mustStatus(t, act(server, "/agent/actions/loan-remind", body, "manager"), 200) // approved again the same day
	if len(core.notices) != 2 || len(core.audits) != 2 {
		t.Errorf("a second run told again: %d notices, %d audits", len(core.notices), len(core.audits))
	}
}

func TestRemindResumesWhereItStoppedAndRechecksTheDebt(t *testing.T) {
	server, store, core, contractID := loanWorld(t)
	body := `{"contract_id":"` + contractID + `"}`
	core.failNotify = func(n Notification) error {
		if len(n.Roles) > 0 {
			return &CoreError{Status: 502}
		}
		return nil
	}
	mustStatus(t, act(server, "/agent/actions/loan-remind", body, "accountant"), 502) // the member was told, the officers were not
	core.failNotify = nil
	mustStatus(t, act(server, "/agent/actions/loan-remind", body, "accountant"), 200)
	if len(core.notices) != 2 {
		t.Errorf("notices = %d, want the member once and the officers once", len(core.notices))
	}
	// A household that paid in full between the suggestion and the approval gets no reminder.
	server, store, core, contractID = loanWorld(t)
	store.repayments["ST"] = []Repayment{{ID: store.id(), ContractID: contractID, AmountVND: 10_000_000, PaidOn: day(2026, 11, 1)}}
	mustStatus(t, act(server, "/agent/actions/loan-remind", `{"contract_id":"`+contractID+`"}`, "accountant"), 409)
	mustStatus(t, act(server, "/agent/actions/loan-remind", `{"contract_id":"00000000-0000-0000-0000-00000000ffff"}`, "accountant"), 404)
	mustStatus(t, act(server, "/agent/actions/loan-remind", `{"contract_id":"`+contractID+`","amount":1}`, "accountant"), 400)
	mustStatus(t, act(server, "/agent/actions/loan-remind", `{"contract_id":"`+contractID+`"}`, "officer"), 401)
	mustStatus(t, do(server, "POST", "/agent/actions/loan-remind", managerST, nil), 403)
	if len(core.notices) != 0 {
		t.Errorf("notices = %+v", core.notices)
	}
	// Another cooperative's contract is not reachable.
	foreign := seed(store, "OTHER", "x", day(2026, 11, 1), 1_000_000, 0)
	mustStatus(t, act(server, "/agent/actions/loan-remind", `{"contract_id":"`+foreign+`"}`, "manager"), 404)
	_ = strconv.Itoa
}
