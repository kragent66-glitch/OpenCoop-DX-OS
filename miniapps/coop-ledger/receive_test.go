// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
)

// callEvent is the web relaying an outbox row: the actor client's token, the cooperative and the event id in headers.
func callEvent(server *Server, receiver string, id int64, htx, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("POST", "/events/"+receiver, strings.NewReader(body))
	req.Header.Set("X-Dxos-App-Gateway", testSecret)
	req.Header.Set("Authorization", tokenWith(map[string]any{"sub": "actor", "azp": "dxos-apps-actor"}))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Dxos-Htx", htx)
	req.Header.Set("X-Dxos-Event-Id", fmt.Sprint(id))
	req.Header.Set("X-DXOS-Acting-Role", "system")
	rec := httptest.NewRecorder()
	server.Handler().ServeHTTP(rec, req)
	return rec
}

func eventBody(id int64, htx, topic, subject string, payload map[string]any) string {
	// The web relay sends the outbox id as a decimal string (core.outbox.id is bigint), as in production.
	raw, _ := json.Marshal(map[string]any{"id": strconv.FormatInt(id, 10), "occurred_at": "2026-11-30T03:00:00Z", "htx_code": htx, "topic": topic, "subject": subject, "payload": payload})
	return string(raw)
}

func readKey(provider, name, key, value string) string {
	return provider + "/" + name + "?" + url.Values{key: {value}}.Encode()
}

func ticketRead(household, status string, amount int64) map[string]any {
	return map[string]any{"ticket_id": "T1", "household_id": household, "status": status, "harvested_on": "2026-06-15", "weight_kg": num(100), "unit_price_vnd": num(amount / 100),
		"amount_vnd": num(amount), "market_code": "CN", "grade_code": "A"}
}

const (
	topicConfirmed = "app.dragon-fruit.intake.confirmed"
	topicVoided    = "app.dragon-fruit.intake.voided"
)

func intakeFixture(t *testing.T) (*Server, *fakeStore, *fakeCore) {
	t.Helper()
	server, store, core := ledgerFixture(t)
	_ = store.AddSeason(context.Background(), "ST", Season{Code: "V1", Name: "Vụ 1", StartsOn: day(2026, 1, 1), EndsOn: day(2026, 9, 30)})
	core.reads = map[string]map[string]any{readKey("dragon-fruit", "ticket-amount", "ticket_id", "T1"): ticketRead("hh1", "CONFIRMED", 5_000_000)}
	return server, store, core
}

func confirm(server *Server, id int64) *httptest.ResponseRecorder {
	return callEvent(server, "dragon-fruit-intake", id, "ST", eventBody(id, "ST", topicConfirmed, "ticket:T1:confirmed", map[string]any{"ticket_id": "T1"}))
}

func void(server *Server, id int64) *httptest.ResponseRecorder {
	return callEvent(server, "dragon-fruit-intake", id, "ST", eventBody(id, "ST", topicVoided, "ticket:T1:voided", map[string]any{"ticket_id": "T1"}))
}

func postingsOf(store *fakeStore, htx string) []Posting { return store.postings[htx] }

func TestConfirmedTicketPostsASaleInItsSeason(t *testing.T) {
	server, store, core := intakeFixture(t)
	mustStatus(t, confirm(server, 11), 200)
	got := postingsOf(store, "ST")
	if len(got) != 1 {
		t.Fatalf("postings = %+v", got)
	}
	p := got[0]
	if p.Kind != "SALE" || p.Scope != "INTERNAL" || p.AmountVND != 5_000_000 || p.HouseholdID != "hh1" || p.SeasonCode != "V1" || p.SourceApp != "dragon-fruit" ||
		p.SourceRef != "ticket:T1:confirmed" || !p.PostedOn.Equal(day(2026, 6, 15)) {
		t.Errorf("posting = %+v", p)
	}
	if len(core.readCalls) != 1 || !strings.HasPrefix(core.readCalls[0], "ST dragon-fruit/ticket-amount?") {
		t.Errorf("reads = %v", core.readCalls)
	}
}

func TestADeliveredEventTwiceChangesTheLedgerOnce(t *testing.T) {
	server, store, core := intakeFixture(t)
	mustStatus(t, confirm(server, 11), 200)
	rec := confirm(server, 11)
	mustStatus(t, rec, 200)
	if !strings.Contains(rec.Body.String(), "duplicate") || len(postingsOf(store, "ST")) != 1 || len(core.readCalls) != 1 {
		t.Errorf("a repeat read or wrote again: %s, %d postings, reads %v", rec.Body.String(), len(postingsOf(store, "ST")), core.readCalls)
	}
	// Another event id for the same document (a resent topic) is stopped by the source.
	mustStatus(t, confirm(server, 12), 200)
	if len(postingsOf(store, "ST")) != 1 {
		t.Errorf("postings = %d", len(postingsOf(store, "ST")))
	}
}

func TestAVoidReversesTheSaleOnce(t *testing.T) {
	server, store, core := intakeFixture(t)
	mustStatus(t, confirm(server, 11), 200)
	core.reads[readKey("dragon-fruit", "ticket-amount", "ticket_id", "T1")] = ticketRead("hh1", "VOID", 5_000_000)
	mustStatus(t, void(server, 12), 200)
	mustStatus(t, void(server, 12), 200) // delivered twice
	mustStatus(t, void(server, 13), 200) // and resent under a new event id
	got := postingsOf(store, "ST")
	if len(got) != 2 {
		t.Fatalf("postings = %+v", got)
	}
	orig, rev := got[0], got[1]
	if rev.AmountVND != -5_000_000 || rev.Kind != "SALE" || rev.ReversesID != orig.ID || rev.SourceRef != "ticket:T1:voided" || rev.HouseholdID != "hh1" || rev.SeasonCode != "V1" || rev.Scope != "INTERNAL" {
		t.Errorf("reversal = %+v of %+v", rev, orig)
	}
	if orig.AmountVND != 5_000_000 { // the ledger is append-only: the original is not touched
		t.Errorf("original = %+v", orig)
	}
}

func TestAVoidWithoutItsOriginalPostsNothingAndAcks(t *testing.T) {
	server, store, core := intakeFixture(t)
	core.reads[readKey("dragon-fruit", "ticket-amount", "ticket_id", "T1")] = ticketRead("hh1", "VOID", 5_000_000)
	mustStatus(t, void(server, 12), 200)
	if len(postingsOf(store, "ST")) != 0 || !store.received["ST"][12] {
		t.Errorf("postings %+v, received %v", postingsOf(store, "ST"), store.received["ST"])
	}
	mustStatus(t, void(server, 12), 200)
}

func TestAVoidEventForATicketThatIsNotVoidIsRefused(t *testing.T) {
	server, store, _ := intakeFixture(t)
	mustStatus(t, confirm(server, 11), 200)
	mustStatus(t, void(server, 12), 422) // the read still says CONFIRMED: nothing is reversed
	if len(postingsOf(store, "ST")) != 1 {
		t.Error("reversed a ticket that is not void")
	}
}

func TestATicketWithoutAMemberIsParkedThenPostedOnAssignment(t *testing.T) {
	server, store, core := intakeFixture(t)
	core.reads[readKey("dragon-fruit", "ticket-amount", "ticket_id", "T1")] = ticketRead("", "CONFIRMED", 5_000_000)
	mustStatus(t, confirm(server, 11), 200)
	if len(postingsOf(store, "ST")) != 0 || len(store.unassigned["ST"]) != 1 {
		t.Fatalf("postings %+v parked %d", postingsOf(store, "ST"), len(store.unassigned["ST"]))
	}
	rec := do(server, "GET", "/unassigned", accountantST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "ticket:T1:confirmed", "5.000.000 đ")
	id := store.unassigned["ST"][0].ID
	mustStatus(t, do(server, "POST", "/unassigned/"+id+"/assign", accountantST, url.Values{"household_id": {"hh-other"}}), 422) // not a household of the cooperative
	mustStatus(t, do(server, "POST", "/unassigned/"+id+"/assign", farmerST, url.Values{"household_id": {"hh1"}}), 403)
	mustStatus(t, do(server, "POST", "/unassigned/"+id+"/assign", accountantST, url.Values{"household_id": {"hh1"}}), 303)
	got := postingsOf(store, "ST")
	if len(got) != 1 || got[0].SourceRef != "ticket:T1:confirmed" || got[0].HouseholdID != "hh1" || got[0].HouseholdName != "Hộ Ba" || got[0].AmountVND != 5_000_000 || got[0].SeasonCode != "V1" {
		t.Errorf("postings = %+v", got)
	}
	mustStatus(t, do(server, "POST", "/unassigned/"+id+"/assign", accountantST, url.Values{"household_id": {"hh2"}}), 409) // assigned once
	if len(postingsOf(store, "ST")) != 1 {
		t.Error("assigned twice")
	}
}

func TestAVoidWhileParkedCancelsTheDocument(t *testing.T) {
	server, store, core := intakeFixture(t)
	core.reads[readKey("dragon-fruit", "ticket-amount", "ticket_id", "T1")] = ticketRead("", "CONFIRMED", 5_000_000)
	mustStatus(t, confirm(server, 11), 200)
	core.reads[readKey("dragon-fruit", "ticket-amount", "ticket_id", "T1")] = ticketRead("", "VOID", 5_000_000)
	mustStatus(t, void(server, 12), 200)
	id := store.unassigned["ST"][0].ID
	mustStatus(t, do(server, "POST", "/unassigned/"+id+"/assign", accountantST, url.Values{"household_id": {"hh1"}}), 409)
	if len(postingsOf(store, "ST")) != 0 {
		t.Error("a voided ticket reached the ledger")
	}
}

func TestOtherDocumentsPostWithTheirKinds(t *testing.T) {
	server, store, core := intakeFixture(t)
	core.reads[readKey("dragon-fruit", "lighting-cost", "lighting_id", "L1")] = map[string]any{"lighting_id": "L1", "household_id": "hh1", "started_on": "2026-05-02", "kwh_consumed": num(300), "cost_vnd": num(900_000), "advanced_by_htx": true}
	core.reads[readKey("coop-finance", "disbursement", "delivery_id", "D1")] = map[string]any{"delivery_id": "D1", "contract_id": "c1", "household_id": "hh1", "season_code": "V1", "confirmed_at": "2026-03-01T20:00:00Z", "amount_vnd": num(12_000_000)}
	core.reads[readKey("coop-finance", "repayment", "repayment_id", "R1")] = map[string]any{"repayment_id": "R1", "contract_id": "c1", "household_id": "hh1", "season_code": "V1", "paid_on": "2026-08-01", "amount_vnd": num(3_000_000), "kind": "PRINCIPAL"}
	mustStatus(t, callEvent(server, "df-lighting", 21, "ST", eventBody(21, "ST", "app.dragon-fruit.lighting.advanced", "lighting:L1:advanced", map[string]any{"lighting_id": "L1"})), 200)
	mustStatus(t, callEvent(server, "finance-loans", 22, "ST", eventBody(22, "ST", "app.coop-finance.loan.disbursed", "delivery:D1:confirmed", map[string]any{"delivery_id": "D1", "season_code": "V1"})), 200)
	mustStatus(t, callEvent(server, "finance-loans", 23, "ST", eventBody(23, "ST", "app.coop-finance.loan.repaid", "repayment:R1", map[string]any{"repayment_id": "R1", "season_code": "V1"})), 200)
	want := []struct {
		kind, ref, season string
		amount            int64
		on                string
	}{{"ADVANCE", "lighting:L1:advanced", "V1", 900_000, "2026-05-02"}, {"LOAN_DISBURSEMENT", "delivery:D1:confirmed", "V1", 12_000_000, "2026-03-02"}, // 20:00 UTC is the next day in Vietnam
		{"LOAN_REPAYMENT", "repayment:R1", "V1", 3_000_000, "2026-08-01"}}
	got := postingsOf(store, "ST")
	if len(got) != len(want) {
		t.Fatalf("postings = %+v", got)
	}
	for i, w := range want {
		p := got[i]
		if p.Kind != w.kind || p.SourceRef != w.ref || p.SeasonCode != w.season || p.AmountVND != w.amount || p.PostedOn.Format(dateLayout) != w.on || p.HouseholdID != "hh1" || p.Scope != "INTERNAL" {
			t.Errorf("posting %d = %+v, want %+v", i, p, w)
		}
	}
	// The loan events carry the season of the contract: it wins over the calendar by date.
	if got[1].SeasonCode != "V1" {
		t.Errorf("season = %q", got[1].SeasonCode)
	}
}

func TestAnEventForTheWrongReceiverOrASubjectThatDoesNotMatchIsRefused(t *testing.T) {
	server, store, _ := intakeFixture(t)
	good := map[string]any{"ticket_id": "T1"}
	cases := []struct {
		name, receiver, body string
		id                   int64
		want                 int
	}{
		{"unknown receiver", "nobody", eventBody(1, "ST", topicConfirmed, "ticket:T1:confirmed", good), 1, 404},
		{"topic of another receiver", "finance-loans", eventBody(1, "ST", topicConfirmed, "ticket:T1:confirmed", good), 1, 422},
		{"unknown topic", "dragon-fruit-intake", eventBody(1, "ST", "app.dragon-fruit.intake.other", "ticket:T1:confirmed", good), 1, 422},
		{"subject of another document", "dragon-fruit-intake", eventBody(1, "ST", topicConfirmed, "ticket:T2:confirmed", good), 1, 422},
		{"subject of the other topic", "dragon-fruit-intake", eventBody(1, "ST", topicConfirmed, "ticket:T1:voided", good), 1, 422},
		{"no document id", "dragon-fruit-intake", eventBody(1, "ST", topicConfirmed, "ticket::confirmed", map[string]any{}), 1, 422},
		{"an id that is a path", "dragon-fruit-intake", eventBody(1, "ST", topicConfirmed, "ticket:../x:confirmed", map[string]any{"ticket_id": "../x"}), 1, 422},
		{"header id differs from the body", "dragon-fruit-intake", eventBody(2, "ST", topicConfirmed, "ticket:T1:confirmed", good), 1, 400},
		{"body names another cooperative", "dragon-fruit-intake", eventBody(1, "OTHER", topicConfirmed, "ticket:T1:confirmed", good), 1, 400},
		{"not json", "dragon-fruit-intake", "x", 1, 400},
	}
	for _, c := range cases {
		if rec := callEvent(server, c.receiver, c.id, "ST", c.body); rec.Code != c.want {
			t.Errorf("%s: %d %s", c.name, rec.Code, rec.Body.String())
		}
	}
	if len(postingsOf(store, "ST")) != 0 || len(store.received["ST"]) != 0 {
		t.Error("a refused event changed the ledger")
	}
}

func TestEventRoutesAcceptOnlyTheRelayedActorToken(t *testing.T) {
	server, store, _ := intakeFixture(t)
	body := eventBody(11, "ST", topicConfirmed, "ticket:T1:confirmed", map[string]any{"ticket_id": "T1"})
	call := func(token string, headers map[string]string) int {
		req := httptest.NewRequest("POST", "/events/dragon-fruit-intake", strings.NewReader(body))
		req.Header.Set("X-Dxos-App-Gateway", testSecret)
		if token != "" {
			req.Header.Set("Authorization", token)
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		server.Handler().ServeHTTP(rec, req)
		return rec.Code
	}
	actor := tokenWith(map[string]any{"sub": "actor", "azp": "dxos-apps-actor"})
	full := map[string]string{"X-Dxos-Htx": "ST", "X-Dxos-Event-Id": "11"}
	for name, c := range map[string]struct {
		token   string
		headers map[string]string
	}{
		"no token":           {"", full},
		"a manager":          {managerST, full},
		"the agent":          {agentTokenFor("ST"), full},
		"another client":     {tokenWith(map[string]any{"sub": "x", "azp": "web", "htx_code": "ST"}), full},
		"no htx header":      {actor, map[string]string{"X-Dxos-Event-Id": "11"}},
		"a bad htx header":   {actor, map[string]string{"X-Dxos-Htx": "st;drop", "X-Dxos-Event-Id": "11"}},
		"no event id header": {actor, map[string]string{"X-Dxos-Htx": "ST"}},
		"a bad event id":     {actor, map[string]string{"X-Dxos-Htx": "ST", "X-Dxos-Event-Id": "abc"}},
	} {
		if code := call(c.token, c.headers); code != 401 && code != 403 {
			t.Errorf("%s: %d", name, code)
		}
	}
	if len(postingsOf(store, "ST")) != 0 {
		t.Error("a forged call posted")
	}
	if code := call(actor, full); code != 200 { // the right call, with the gateway's secret
		t.Errorf("the relayed call got %d", code)
	}
	// Without the gateway secret nothing passes.
	req := httptest.NewRequest("POST", "/events/dragon-fruit-intake", strings.NewReader(body))
	req.Header.Set("Authorization", actor)
	rec := httptest.NewRecorder()
	server.Handler().ServeHTTP(rec, req)
	mustStatus(t, rec, 403)
}

func TestReadFailuresMapToRetryOrPermanent(t *testing.T) {
	server, store, core := intakeFixture(t)
	key := readKey("dragon-fruit", "ticket-amount", "ticket_id", "T1")
	for status, want := range map[int]int{500: 503, 502: 503, 429: 503, 408: 503, 404: 422, 403: 422, 400: 422} {
		core.readErrs = map[string]error{key: &CoreError{Status: status}}
		if rec := confirm(server, 11); rec.Code != want {
			t.Errorf("read status %d: got %d, want %d", status, rec.Code, want)
		}
	}
	core.readErrs = map[string]error{key: errNoCore}
	mustStatus(t, confirm(server, 11), 503)
	if len(postingsOf(store, "ST")) != 0 || store.received["ST"][11] {
		t.Error("a failed read recorded the event: it must be tried again")
	}
	core.readErrs = nil
	mustStatus(t, confirm(server, 11), 200) // the retry works
	if len(postingsOf(store, "ST")) != 1 {
		t.Error("the retry did not post")
	}
	// An answer that is not a document is permanent.
	core.reads[key] = map[string]any{"household_id": "hh1", "amount_vnd": "five", "harvested_on": "2026-06-15"}
	mustStatus(t, confirm(server, 14), 422)
}

func TestEventsOfOneCooperativeNeverReachAnother(t *testing.T) {
	server, store, core := intakeFixture(t)
	core.reads[readKey("dragon-fruit", "ticket-amount", "ticket_id", "T1")] = ticketRead("hx9", "CONFIRMED", 7_000_000)
	body := eventBody(31, "OTHER", topicConfirmed, "ticket:T1:confirmed", map[string]any{"ticket_id": "T1"})
	mustStatus(t, callEvent(server, "dragon-fruit-intake", 31, "OTHER", body), 200)
	if len(postingsOf(store, "ST")) != 0 || len(postingsOf(store, "OTHER")) != 1 || postingsOf(store, "OTHER")[0].HouseholdID != "hx9" {
		t.Errorf("ST %+v OTHER %+v", postingsOf(store, "ST"), postingsOf(store, "OTHER"))
	}
	if len(core.readCalls) != 1 || !strings.HasPrefix(core.readCalls[0], "OTHER ") {
		t.Errorf("the read was not made for OTHER: %v", core.readCalls)
	}
	// The same event id in ST is a different event: received_events is per cooperative.
	mustStatus(t, callEvent(server, "dragon-fruit-intake", 31, "ST", eventBody(31, "ST", topicConfirmed, "ticket:T1:confirmed", map[string]any{"ticket_id": "T1"})), 200)
	if len(postingsOf(store, "ST")) != 1 {
		t.Error("an event id used in OTHER hid the one of ST")
	}
}

func TestNewKindsLeaveTheDistributionNumbersUnchanged(t *testing.T) {
	server, store, _ := intakeFixture(t)
	mustStatus(t, do(server, "POST", "/postings", accountantST, posting("INTERNAL", "SERVICE_FEE", "hh1", "30.000.000", "300.000.000", "PT-001")), 303)
	mustStatus(t, do(server, "POST", "/postings", accountantST, posting("EXTERNAL", "SALE", "", "50.000.000", "0", "HD-77")), 303)
	ctx := context.Background()
	in0, ex0, _ := store.YearResults(ctx, "ST", 2026)
	use0, _ := store.YearUsage(ctx, "ST", 2026)
	for _, kind := range []string{"ADVANCE", "LOAN_DISBURSEMENT", "LOAN_REPAYMENT", "SETTLEMENT_OFFSET"} {
		_ = store.AddPosting(ctx, "ST", Posting{PostedOn: day(2026, 6, 1), Scope: "INTERNAL", Kind: kind, HouseholdID: "hh1", HouseholdName: "Hộ Ba", AmountVND: -777_000_000, ServiceUsageVND: 0, SourceApp: "x", SourceRef: kind, CreatedByName: "n"})
	}
	in1, ex1, _ := store.YearResults(ctx, "ST", 2026)
	use1, _ := store.YearUsage(ctx, "ST", 2026)
	if in0 != in1 || ex0 != ex1 || fmt.Sprint(use0) != fmt.Sprint(use1) || in1 != 30_000_000 || ex1 != 50_000_000 {
		t.Errorf("results %d %d -> %d %d, usage %v -> %v", in0, ex0, in1, ex1, use0, use1)
	}
	rec := do(server, "GET", "/postings?year=2026", accountantST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Công nợ nội bộ", "Tạm ứng điện", "Giải ngân vật tư", "Trả nợ", "Bù trừ khi quyết toán", "30.000.000 đ", "50.000.000 đ")
}

func TestALateVoidMarksTheIssuedSettlement(t *testing.T) {
	server, store, core := issueFixture(t)
	mustStatus(t, callAction(server, issuePath, approved(t, server, nil), "accountant", "ST"), 200)
	// A ticket of the season is voided after the settlement was issued: the reversal is written and the accountant is told.
	_ = store.AddPosting(context.Background(), "ST", Posting{PostedOn: day(2026, 6, 15), Scope: "INTERNAL", Kind: "SALE", HouseholdID: "hh1", HouseholdName: "Hộ hh1", SeasonCode: "V1", AmountVND: 5_000_000, SourceApp: "dragon-fruit", SourceRef: "ticket:T1:confirmed", CreatedByName: "n"})
	core.reads[readKey("dragon-fruit", "ticket-amount", "ticket_id", "T1")] = ticketRead("hh1", "VOID", 5_000_000)
	mustStatus(t, void(server, 40), 200)
	if st := store.settlements["ST"][0]; !st.ChangedAfter || st.Status != "ISSUED" {
		t.Errorf("settlement = %+v", st)
	}
	rec := do(server, "GET", "/settlements", accountantST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Có chứng từ thay đổi sau phát hành")
}

func relayRead(server *Server, path, htx string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("GET", path, nil)
	req.Header.Set("X-Dxos-App-Gateway", testSecret)
	req.Header.Set("Authorization", tokenWith(map[string]any{"sub": "actor", "azp": "dxos-apps-actor"}))
	req.Header.Set("X-Dxos-Htx", htx)
	req.Header.Set("X-DXOS-Acting-Role", "system")
	rec := httptest.NewRecorder()
	server.Handler().ServeHTTP(rec, req)
	return rec
}

func TestSettlementOffsetRead(t *testing.T) {
	server, store, _ := issueFixture(t)
	draft, _ := store.CreateSettlement(context.Background(), "ST", Settlement{HouseholdID: "hh9", SeasonCode: "V1", CreatedByName: "n"})
	mustStatus(t, callAction(server, issuePath, approved(t, server, nil), "accountant", "ST"), 200)
	id := store.settlements["ST"][1].ID
	rec := relayRead(server, "/internal/reads/settlement-offset?settlement_id="+id, "ST")
	mustStatus(t, rec, 200)
	var got map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &got)
	if got["settlement_id"] != id || got["household_id"] != "hh1" || got["season_code"] != "V1" || got["principal_vnd"] != float64(30_000_000) || got["interest_vnd"] != float64(5_000_000) ||
		got["advances_vnd"] != float64(4_000_000) || got["issued_on"] != "2026-11-30" || got["as_of"] != "2026-11-30" || len(got) != 8 {
		t.Errorf("answer = %v", got)
	}
	mustStatus(t, relayRead(server, "/internal/reads/settlement-offset?settlement_id="+id, "OTHER"), 404) // another cooperative's id
	mustStatus(t, relayRead(server, "/internal/reads/settlement-offset?settlement_id="+draft, "ST"), 404) // a draft has no offset
	mustStatus(t, relayRead(server, "/internal/reads/settlement-offset?settlement_id=x", "ST"), 400)
	mustStatus(t, do(server, "GET", "/internal/reads/settlement-offset?settlement_id="+id, accountantST, nil), 401) // a person may not use the read route
	mustStatus(t, do(server, "GET", "/internal/reads/settlement-offset?settlement_id="+id, agentTokenFor("ST"), nil), 401)
}

func TestSeasonsReadAndPages(t *testing.T) {
	server, _, _ := ledgerFixture(t)
	rec := relayRead(server, "/internal/reads/seasons", "ST")
	mustStatus(t, rec, 200)
	if strings.TrimSpace(rec.Body.String()) != "[]" {
		t.Errorf("empty calendar = %s", rec.Body.String())
	}
	add := func(code, from, to string) int {
		return do(server, "POST", "/seasons", accountantST, url.Values{"code": {code}, "name": {"Vụ " + code}, "starts_on": {from}, "ends_on": {to}}).Code
	}
	if add("V1", "2026-01-01", "2026-06-30") != 303 || add("V2", "2026-07-01", "2026-12-31") != 303 {
		t.Fatal("two seasons that touch but do not overlap")
	}
	for name, code := range map[string]int{"overlap": add("V3", "2026-06-30", "2026-08-01"), "same code": add("V1", "2027-01-01", "2027-02-01"),
		"ends before it starts": add("V4", "2027-03-01", "2027-02-01"), "bad code": add("a b", "2027-01-01", "2027-02-01"), "bad date": add("V5", "x", "2027-02-01")} {
		want := 422
		if name == "overlap" || name == "same code" {
			want = 409
		}
		if code != want {
			t.Errorf("%s: %d, want %d", name, code, want)
		}
	}
	mustStatus(t, do(server, "POST", "/seasons", officerST, url.Values{"code": {"V9"}}), 403)
	page := do(server, "GET", "/seasons", accountantST, nil)
	mustStatus(t, page, 200)
	contains(t, page, "V1", "V2", "Vụ V1")
	rec = relayRead(server, "/internal/reads/seasons", "ST")
	var list []map[string]string
	_ = json.Unmarshal(rec.Body.Bytes(), &list)
	if len(list) != 2 || list[0]["code"] != "V1" && list[1]["code"] != "V1" {
		t.Errorf("seasons = %v", list)
	}
	mustStatus(t, relayRead(server, "/internal/reads/seasons", "OTHER"), 200)
	if strings.Contains(relayRead(server, "/internal/reads/seasons", "OTHER").Body.String(), "V1") {
		t.Error("OTHER reads the seasons of ST")
	}
	mustStatus(t, do(server, "POST", "/seasons/V2/delete", accountantST, nil), 303)
	if page := do(server, "GET", "/seasons", accountantST, nil); strings.Contains(page.Body.String(), "Vụ V2") {
		t.Error("the season was not deleted")
	}
}
