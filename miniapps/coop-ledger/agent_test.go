// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func tokenWith(claims map[string]any) string {
	payload, _ := json.Marshal(claims)
	return "Bearer x." + base64.RawURLEncoding.EncodeToString(payload) + ".y"
}

func agentTokenFor(htx string) string {
	return tokenWith(map[string]any{"sub": "agent-" + htx, "htx_code": htx, "azp": "dxos-agent-" + htx, "realm_access": map[string]any{"roles": []string{"agent"}}})
}

// callAction is the web's executor: the actor token plus the three acting headers.
func callAction(server *Server, path, body, role, htx string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("POST", path, strings.NewReader(body))
	req.Header.Set("X-Dxos-App-Gateway", testSecret)
	req.Header.Set("Authorization", tokenWith(map[string]any{"sub": "actor", "azp": "dxos-apps-actor"}))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Dxos-Acting-Sub", "u4")
	req.Header.Set("X-Dxos-Acting-Role", role)
	req.Header.Set("X-Dxos-Acting-Htx", htx)
	rec := httptest.NewRecorder()
	server.Handler().ServeHTTP(rec, req)
	return rec
}

const issuePath = "/agent/actions/settlement-issue"

func seed(store *fakeStore, htx, household, season, scope, kind string, amount int64) {
	_ = store.AddPosting(context.Background(), htx, Posting{PostedOn: day(2026, 6, 1), Scope: scope, Kind: kind, HouseholdID: household,
		HouseholdName: "Hộ " + household, SeasonCode: season, AmountVND: amount, SourceApp: "manual", CreatedByName: "n"})
}

// endSeason puts a season that ended before the test's today (30 November 2026) in the calendar.
func endSeason(store *fakeStore, htx, code string) {
	_ = store.AddSeason(context.Background(), htx, Season{Code: code, Name: "Vụ " + code, StartsOn: day(2026, 1, 1), EndsOn: day(2026, 9, 30)})
}

func loanKey(household, season, asOf string) string {
	return "coop-finance/loan-balance?" + url.Values{"household_id": {household}, "season_code": {season}, "as_of": {asOf}}.Encode()
}

func num(n int64) json.Number { return json.Number(fmt.Sprint(n)) }

func loanAnswer(principal, interest, advances int64) map[string]any {
	return map[string]any{"contract_id": "c1", "principal_outstanding_vnd": num(principal), "interest_due_vnd": num(interest), "advances_outstanding_vnd": num(advances), "as_of": "2026-11-30"}
}

// issueFixture: member hh1 sold 120 million in V1 (ended) and paid a 2 million fee; coop-finance says 30 million principal, 5 million
// interest and 4 million advances.
func issueFixture(t *testing.T) (*Server, *fakeStore, *fakeCore) {
	t.Helper()
	server, store, core := ledgerFixture(t)
	endSeason(store, "ST", "V1")
	seed(store, "ST", "hh1", "V1", "INTERNAL", "SALE", 100_000_000)
	seed(store, "ST", "hh1", "V1", "INTERNAL", "SALE", 20_000_000)
	seed(store, "ST", "hh1", "V1", "INTERNAL", "SERVICE_FEE", 2_000_000)
	seed(store, "ST", "hh1", "V1", "INTERNAL", "INTEREST", 777) // interest comes from coop-finance only
	core.reads = map[string]map[string]any{loanKey("hh1", "V1", "2026-11-30"): loanAnswer(30_000_000, 5_000_000, 4_000_000)}
	return server, store, core
}

type suggestionBody struct {
	Suggestions []struct {
		Action   string            `json:"action"`
		Payload  map[string]any    `json:"payload"`
		Labels   map[string]string `json:"labels"`
		ReasonVI string            `json:"reason_vi"`
		Subjects []string          `json:"subjects"`
	} `json:"suggestions"`
}

func suggestions(t *testing.T, server *Server, token string) suggestionBody {
	t.Helper()
	rec := do(server, "GET", "/agent/suggestions", token, nil)
	mustStatus(t, rec, 200)
	var out suggestionBody
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// approved is the payload the approver sees, with the fee they typed (nil keeps the suggested one), as the action's body.
func approved(t *testing.T, server *Server, fee any) string {
	t.Helper()
	got := suggestions(t, server, agentTokenFor("ST"))
	if len(got.Suggestions) != 1 {
		t.Fatalf("suggestions = %+v", got)
	}
	payload := got.Suggestions[0].Payload
	if fee != nil {
		payload["service_fee_vnd"] = fee
	}
	raw, _ := json.Marshal(payload)
	return string(raw)
}

func TestSuggestionAmountsComeFromTheLedgerAndTheLoanRead(t *testing.T) {
	server, _, core := issueFixture(t)
	got := suggestions(t, server, agentTokenFor("ST"))
	if len(got.Suggestions) != 1 {
		t.Fatalf("suggestions = %+v", got)
	}
	s := got.Suggestions[0]
	if s.Action != "settlement.issue" || s.Payload["household_id"] != "hh1" || s.Payload["season_code"] != "V1" || s.Payload["service_fee_vnd"] != float64(2_000_000) ||
		s.Payload["as_of"] != "2026-11-30" || len(fmt.Sprint(s.Payload["basis_digest"])) != 64 {
		t.Errorf("suggestion = %+v", s)
	}
	// 120.000.000 - (30.000.000 + 4.000.000) - 5.000.000 - 2.000.000 = 79.000.000; the interest posting of the ledger is not used.
	want := map[string]string{"household_name": "Hộ hh1", "sales_vnd": "120.000.000", "principal_vnd": "34.000.000", "advances_vnd": "4.000.000", "interest_vnd": "5.000.000",
		"service_fee_vnd": "2.000.000", "net_vnd": "79.000.000", "as_of": "30/11/2026"}
	for k, v := range want {
		if s.Labels[k] != v {
			t.Errorf("label %s = %q, want %q", k, s.Labels[k], v)
		}
	}
	if len(core.readCalls) != 1 || core.readCalls[0] != "ST "+loanKey("hh1", "V1", "2026-11-30") {
		t.Errorf("reads = %v", core.readCalls)
	}
	if len(s.Subjects) != 1 || s.Subjects[0] != "household:hh1" || s.ReasonVI == "" {
		t.Errorf("subjects or reason = %+v", s)
	}
}

func TestSuggestsOnlyEndedSeasonsWithPostingsAndNoSettlement(t *testing.T) {
	server, store, core := issueFixture(t)
	_ = store.AddSeason(context.Background(), "ST", Season{Code: "V2", Name: "Vụ 2", StartsOn: day(2026, 10, 1), EndsOn: day(2027, 3, 31)}) // still running
	seed(store, "ST", "hh2", "V1", "EXTERNAL", "SALE", 9)                                                                                   // external only: no pair
	seed(store, "ST", "hh3", "V1", "INTERNAL", "SALE", 7)                                                                                   // already settled
	seed(store, "ST", "hh4", "", "INTERNAL", "SALE", 7)                                                                                     // no season on the posting
	seed(store, "ST", "hh5", "V2", "INTERNAL", "SALE", 7)                                                                                   // the season has not ended
	seed(store, "ST", "hh6", "V9", "INTERNAL", "SALE", 7)                                                                                   // a season not in the calendar
	_, _ = store.CreateSettlement(context.Background(), "ST", Settlement{HouseholdID: "hh3", SeasonCode: "V1", CreatedByName: "n"})
	core.reads[loanKey("hh3", "V1", "2026-11-30")] = loanAnswer(1, 1, 1)
	got := suggestions(t, server, agentTokenFor("ST"))
	if len(got.Suggestions) != 1 || got.Suggestions[0].Payload["household_id"] != "hh1" { // hh4: a manual posting with no season stays out
		t.Fatalf("suggestions = %+v", got)
	}
}

func TestSuggestionWithoutFinanceHasZeroDebtAndSaysSo(t *testing.T) {
	server, _, core := issueFixture(t)
	delete(core.reads, loanKey("hh1", "V1", "2026-11-30")) // the core answers 404: coop-finance is not there
	s := suggestions(t, server, agentTokenFor("ST")).Suggestions[0]
	if s.Labels["principal_vnd"] != "0" || s.Labels["interest_vnd"] != "0" || s.Labels["net_vnd"] != "118.000.000" || !strings.Contains(s.Labels["finance_note"], "Không có số liệu vay") ||
		!strings.Contains(s.ReasonVI, "Không có số liệu vay") {
		t.Errorf("suggestion = %+v", s)
	}
}

// The web relay answers 403 READ_NOT_DECLARED when coop-finance is not installed and 403 APP_NOT_ENABLED when it is off for
// the cooperative: both mean "no finance", the same as a 404.
func TestSuggestionWhenFinanceIsNotInstalledOrOffHasZeroDebt(t *testing.T) {
	for _, code := range []string{"READ_NOT_DECLARED", "APP_NOT_ENABLED"} {
		server, _, core := issueFixture(t)
		core.readErrs = map[string]error{loanKey("hh1", "V1", "2026-11-30"): &CoreError{Status: 403, Code: code}}
		got := suggestions(t, server, agentTokenFor("ST")).Suggestions
		if len(got) != 1 || got[0].Labels["principal_vnd"] != "0" || !strings.Contains(got[0].Labels["finance_note"], "Không có số liệu vay") {
			t.Errorf("%s: suggestions = %+v", code, got)
		}
	}
	server, _, core := issueFixture(t)
	core.readErrs = map[string]error{loanKey("hh1", "V1", "2026-11-30"): &CoreError{Status: 403, Code: "USER_MODE_NOT_ALLOWED"}}
	if got := suggestions(t, server, agentTokenFor("ST")); len(got.Suggestions) != 0 {
		t.Errorf("another 403 must not read as no finance: %+v", got)
	}
}

func TestSuggestionIsSkippedWhenTheLoanReadFails(t *testing.T) {
	server, _, core := issueFixture(t)
	core.readErrs = map[string]error{loanKey("hh1", "V1", "2026-11-30"): &CoreError{Status: 502}}
	if got := suggestions(t, server, agentTokenFor("ST")); len(got.Suggestions) != 0 {
		t.Errorf("suggested with wrong numbers: %+v", got)
	}
}

func TestSuggestionsAreCappedAtTenAndNeverCrossCooperatives(t *testing.T) {
	server, store, core := ledgerFixture(t)
	endSeason(store, "ST", "V1")
	endSeason(store, "OTHER", "V9")
	for i := 0; i < 14; i++ {
		seed(store, "ST", fmt.Sprintf("h%02d", i), "V1", "INTERNAL", "SALE", 1000)
	}
	seed(store, "OTHER", "hx9", "V9", "INTERNAL", "SALE", 1000)
	if n := len(suggestions(t, server, agentTokenFor("ST")).Suggestions); n != 10 {
		t.Errorf("got %d", n)
	}
	got := suggestions(t, server, agentTokenFor("OTHER"))
	if len(got.Suggestions) != 1 || got.Suggestions[0].Payload["household_id"] != "hx9" {
		t.Errorf("OTHER saw %+v", got)
	}
	for _, call := range core.readCalls {
		if strings.HasPrefix(call, "OTHER ") && !strings.Contains(call, "hx9") {
			t.Errorf("a read of OTHER named a member of ST: %s", call)
		}
	}
}

func TestSuggestionsRefuseEveryTokenButTheAgents(t *testing.T) {
	server, _, _ := ledgerFixture(t)
	for _, token := range []string{managerST, accountantST, farmerST, "",
		tokenWith(map[string]any{"sub": "a", "htx_code": "ST", "azp": "dxos-agent-ST"}),                                                     // no agent role
		tokenWith(map[string]any{"sub": "a", "htx_code": "ST", "azp": "web", "realm_access": map[string]any{"roles": []string{"agent"}}})} { // not the agent client
		if rec := do(server, "GET", "/agent/suggestions", token, nil); rec.Code != 401 && rec.Code != 403 {
			t.Errorf("%.30s... got %d", token, rec.Code)
		}
	}
	// The agent's token is not a person: the money pages stay closed to it.
	mustStatus(t, do(server, "GET", "/settlements", agentTokenFor("ST"), nil), 403)
}

func TestIssueWritesTheSettlementOffsetsAuditAndEvent(t *testing.T) {
	server, store, core := issueFixture(t)
	body := approved(t, server, 2_500_000) // the accountant edited the fee
	rec := callAction(server, issuePath, body, "accountant", "ST")
	mustStatus(t, rec, 200)
	if n := len(store.settlements["ST"]); n != 1 {
		t.Fatalf("settlements = %d", n)
	}
	st := store.settlements["ST"][0]
	if st.Status != "ISSUED" || st.SalesVND != 120_000_000 || st.PrincipalVND != 34_000_000 || st.AdvancesVND != 4_000_000 || st.InterestVND != 5_000_000 ||
		st.ServiceFeeVND != 2_500_000 || st.NetVND != 78_500_000 || st.HouseholdName != "Hộ hh1" {
		t.Errorf("settlement = %+v", st)
	}
	if st.IssuedOn == nil || !st.IssuedOn.Equal(day(2026, 11, 30)) || st.DueOn == nil || !st.DueOn.Equal(day(2026, 12, 7)) {
		t.Errorf("issued %v due %v: the due date is seven days after the issue", st.IssuedOn, st.DueOn)
	}
	if !strings.Contains(rec.Body.String(), st.ID) || !strings.Contains(rec.Body.String(), `"created":true`) {
		t.Errorf("answer = %s", rec.Body.String())
	}
	if len(core.audits) != 1 || core.audits[0].op != "SETTLEMENT_ISSUED" || core.audits[0].subject != "settlement:"+st.ID || core.audits[0].who.Htx != "ST" || core.audits[0].who.Authorization != "" {
		t.Errorf("audits = %+v", core.audits)
	}
	offsets := map[string]int64{}
	for _, p := range store.postings["ST"] {
		if p.Kind == "SETTLEMENT_OFFSET" {
			offsets[p.SourceRef] = p.AmountVND
			if p.Scope != "INTERNAL" || p.HouseholdID != "hh1" || p.SeasonCode != "V1" || p.SourceApp != "coop-ledger" {
				t.Errorf("offset = %+v", p)
			}
		}
	}
	want := map[string]int64{"settlement:" + st.ID + ":offset-principal": -30_000_000, "settlement:" + st.ID + ":offset-interest": -5_000_000, "settlement:" + st.ID + ":offset-advances": -4_000_000}
	if fmt.Sprint(offsets) != fmt.Sprint(want) {
		t.Errorf("offsets = %v, want %v", offsets, want)
	}
	if len(core.emitted) != 1 || core.emitted[0] != "settlement.issued settlement:"+st.ID+":issued" {
		t.Errorf("emitted = %v", core.emitted)
	}
	if st.ChangedAfter {
		t.Error("the offsets marked their own settlement as changed")
	}
}

func TestIssueIsIdempotentAndNeverTouchesAnIssuedSettlement(t *testing.T) {
	server, store, core := issueFixture(t)
	body := approved(t, server, nil)
	mustStatus(t, callAction(server, issuePath, body, "accountant", "ST"), 200)
	seed(store, "ST", "hh1", "V1", "INTERNAL", "SALE", 500) // a later posting must not change what was issued
	rec := callAction(server, issuePath, body, "manager", "ST")
	mustStatus(t, rec, 200)
	if len(store.settlements["ST"]) != 1 || !strings.Contains(rec.Body.String(), `"created":false`) {
		t.Fatalf("second run: %d settlements, %s", len(store.settlements["ST"]), rec.Body.String())
	}
	if st := store.settlements["ST"][0]; st.Status != "ISSUED" || st.SalesVND != 120_000_000 {
		t.Errorf("an issued settlement was changed: %+v", st)
	}
	offsets := 0
	for _, p := range store.postings["ST"] {
		if p.Kind == "SETTLEMENT_OFFSET" {
			offsets++
		}
	}
	if offsets != 3 || len(store.events["ST"]) != 1 || len(core.audits) != 1 {
		t.Errorf("offsets %d events %d audits %d: issued twice must write once", offsets, len(store.events["ST"]), len(core.audits))
	}
}

func TestIssueRefusesAStaleDigestAndSaysWhy(t *testing.T) {
	server, store, core := issueFixture(t)
	body := approved(t, server, nil)
	seed(store, "ST", "hh1", "V1", "INTERNAL", "SALE", 1_000_000) // a posting arrived after the approver looked
	rec := callAction(server, issuePath, body, "accountant", "ST")
	mustStatus(t, rec, 409)
	if !strings.Contains(rec.Body.String(), "Số liệu đã thay đổi, AI sẽ soạn lại") {
		t.Errorf("no reason: %s", rec.Body.String())
	}
	if len(store.settlements["ST"]) != 0 || len(core.audits) != 0 || len(store.events["ST"]) != 0 {
		t.Error("a refused action wrote something")
	}
	// The same when the loan balance moved.
	server, store, core = issueFixture(t)
	body = approved(t, server, nil)
	core.reads[loanKey("hh1", "V1", "2026-11-30")] = loanAnswer(30_000_000, 5_000_001, 4_000_000)
	mustStatus(t, callAction(server, issuePath, body, "accountant", "ST"), 409)
	if len(store.settlements["ST"]) != 0 {
		t.Error("issued although the loan balance changed")
	}
}

func TestIssueDigestIgnoresTheEditedFeeButNotTheOtherFields(t *testing.T) {
	server, store, _ := issueFixture(t)
	mustStatus(t, callAction(server, issuePath, approved(t, server, 0), "accountant", "ST"), 200) // fee 0 is allowed
	if st := store.settlements["ST"][0]; st.ServiceFeeVND != 0 || st.NetVND != 81_000_000 {
		t.Errorf("settlement = %+v", st)
	}
	server, store, _ = issueFixture(t)
	body := strings.Replace(approved(t, server, nil), `"household_id":"hh1"`, `"household_id":"hh1x"`, 1) // another member, same digest
	mustStatus(t, callAction(server, issuePath, body, "accountant", "ST"), 404)
	if len(store.settlements["ST"]) != 0 {
		t.Error("issued for a member without postings")
	}
}

func TestIssueRefusesAnOldOrFutureProposal(t *testing.T) {
	server, store, core := issueFixture(t)
	for asOf, reason := range map[string]string{"2026-11-26": "quá 3 ngày", "2026-12-01": "ở tương lai"} { // four days old, tomorrow
		body := fmt.Sprintf(`{"household_id":"hh1","season_code":"V1","service_fee_vnd":0,"as_of":%q,"basis_digest":%q}`, asOf, strings.Repeat("a", 64))
		rec := callAction(server, issuePath, body, "accountant", "ST")
		mustStatus(t, rec, 409)
		if !strings.Contains(rec.Body.String(), reason) {
			t.Errorf("%s: no reason: %s", asOf, rec.Body.String())
		}
	}
	if len(store.settlements["ST"]) != 0 || len(core.audits) != 0 {
		t.Error("a stale proposal issued")
	}
	// Three days old is still fresh: the digest of that day is what decides.
	core.reads[loanKey("hh1", "V1", "2026-11-27")] = loanAnswer(30_000_000, 5_000_000, 4_000_000)
	b, _, err := server.settlementBasis(context.Background(), "ST", "hh1", "V1", day(2026, 11, 27))
	if err != nil {
		t.Fatal(err)
	}
	body := fmt.Sprintf(`{"household_id":"hh1","season_code":"V1","service_fee_vnd":0,"as_of":"2026-11-27","basis_digest":%q}`, b.Digest)
	mustStatus(t, callAction(server, issuePath, body, "accountant", "ST"), 200)
}

func TestIssueRefusesAndNamesAManualDraft(t *testing.T) {
	server, store, core := issueFixture(t)
	body := approved(t, server, nil)
	id, _ := store.CreateSettlement(context.Background(), "ST", Settlement{HouseholdID: "hh1", SeasonCode: "V1", CreatedByName: "n"})
	rec := callAction(server, issuePath, body, "accountant", "ST")
	mustStatus(t, rec, 409)
	if !strings.Contains(rec.Body.String(), id) || !strings.Contains(rec.Body.String(), "nháp") {
		t.Errorf("the draft is not named: %s", rec.Body.String())
	}
	if st := store.settlements["ST"][0]; st.Status != "DRAFT" || len(core.audits) != 0 || len(store.events["ST"]) != 0 {
		t.Error("the manual draft was issued or touched")
	}
}

func TestIssueFailsWholeWhenTheAuditFails(t *testing.T) {
	server, store, core := issueFixture(t)
	body := approved(t, server, nil)
	core.failAudit = errNoCore
	rec := callAction(server, issuePath, body, "accountant", "ST")
	mustStatus(t, rec, 502)
	if len(store.settlements["ST"]) != 0 || len(store.events["ST"]) != 0 {
		t.Error("issued although the audit failed")
	}
	for _, p := range store.postings["ST"] {
		if p.Kind == "SETTLEMENT_OFFSET" {
			t.Error("an offset was written although the audit failed")
		}
	}
}

func TestIssueFailsWhenTheLoanBalanceCannotBeRead(t *testing.T) {
	server, store, core := issueFixture(t)
	body := approved(t, server, nil)
	core.readErrs = map[string]error{loanKey("hh1", "V1", "2026-11-30"): &CoreError{Status: 502}}
	mustStatus(t, callAction(server, issuePath, body, "accountant", "ST"), 502)
	if len(store.settlements["ST"]) != 0 {
		t.Error("issued without the loan balance")
	}
}

func TestIssueEventIsSentLaterWhenTheCoreIsDown(t *testing.T) {
	server, store, core := issueFixture(t)
	core.failEmit = &CoreError{Status: 503}
	mustStatus(t, callAction(server, issuePath, approved(t, server, nil), "accountant", "ST"), 200) // issued; the event waits
	if len(core.emitted) != 0 || len(store.events["ST"]) != 1 || store.events["ST"][0].sent {
		t.Fatalf("emitted %v", core.emitted)
	}
	core.failEmit = nil
	suggestions(t, server, agentTokenFor("ST")) // the agent's next call sends what waits
	if len(core.emitted) != 1 || !store.events["ST"][0].sent {
		t.Errorf("emitted %v", core.emitted)
	}
}

func TestIssueRefusals(t *testing.T) {
	server, store, _ := issueFixture(t)
	seed(store, "OTHER", "hx9", "V1", "INTERNAL", "SALE", 100)
	digest := strings.Repeat("a", 64)
	ok := func(extra string) string {
		return `{"household_id":"hh1","season_code":"V1","as_of":"2026-11-30","basis_digest":"` + digest + `"` + extra + `}`
	}
	cases := []struct {
		name, body, role, htx string
		want                  int
	}{
		{"negative fee", ok(`,"service_fee_vnd":-1`), "accountant", "ST", 400},
		{"fractional fee", ok(`,"service_fee_vnd":1.5`), "accountant", "ST", 400},
		{"text fee", ok(`,"service_fee_vnd":"5"`), "accountant", "ST", 400},
		{"too big fee", ok(`,"service_fee_vnd":10000000001`), "accountant", "ST", 400},
		{"missing fee", ok(``), "accountant", "ST", 400},
		{"bad digest", `{"household_id":"hh1","season_code":"V1","as_of":"2026-11-30","service_fee_vnd":0,"basis_digest":"zz"}`, "accountant", "ST", 400},
		{"bad day", `{"household_id":"hh1","season_code":"V1","as_of":"yesterday","service_fee_vnd":0,"basis_digest":"` + digest + `"}`, "accountant", "ST", 400},
		{"bad season", `{"household_id":"hh1","season_code":"a b","as_of":"2026-11-30","service_fee_vnd":0,"basis_digest":"` + digest + `"}`, "accountant", "ST", 400},
		{"missing household", `{"season_code":"V1","as_of":"2026-11-30","service_fee_vnd":0,"basis_digest":"` + digest + `"}`, "accountant", "ST", 400},
		{"not json", `x`, "accountant", "ST", 400},
		{"unknown household", strings.Replace(ok(`,"service_fee_vnd":0`), "hh1", "nobody", 1), "accountant", "ST", 404},
		{"other cooperative's household", strings.Replace(ok(`,"service_fee_vnd":0`), "hh1", "hx9", 1), "accountant", "ST", 404},
		{"officer may not approve", ok(`,"service_fee_vnd":0`), "officer", "ST", 401},
		{"system may not approve", ok(`,"service_fee_vnd":0`), "system", "ST", 401},
	}
	for _, c := range cases {
		rec := callAction(server, issuePath, c.body, c.role, c.htx)
		if rec.Code != c.want {
			t.Errorf("%s: %d %s", c.name, rec.Code, rec.Body.String())
		}
		if (c.want == 404 || c.want == 400) && !strings.Contains(rec.Body.String(), "message_vi") {
			t.Errorf("%s: no message_vi: %s", c.name, rec.Body.String())
		}
	}
	if len(store.settlements["ST"])+len(store.settlements["OTHER"]) != 0 {
		t.Error("a refused action created a settlement")
	}
}

func TestActionRouteRefusesPeopleAndTheAgent(t *testing.T) {
	server, store, _ := issueFixture(t)
	for _, token := range []string{managerST, accountantST, agentTokenFor("ST")} {
		req := httptest.NewRequest("POST", issuePath, strings.NewReader(`{"household_id":"hh1","season_code":"V1"}`))
		req.Header.Set("X-Dxos-App-Gateway", testSecret)
		req.Header.Set("Authorization", token)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		server.Handler().ServeHTTP(rec, req)
		if rec.Code != 403 {
			t.Errorf("got %d", rec.Code)
		}
	}
	if len(store.settlements["ST"]) != 0 {
		t.Error("created without a person's approval")
	}
}

func TestIssueAllowsANegativeNet(t *testing.T) {
	server, store, core := issueFixture(t)
	core.reads[loanKey("hh1", "V1", "2026-11-30")] = loanAnswer(200_000_000, 0, 0)
	mustStatus(t, callAction(server, issuePath, approved(t, server, nil), "accountant", "ST"), 200)
	if st := store.settlements["ST"][0]; st.NetVND != -82_000_000 {
		t.Errorf("net = %d", st.NetVND)
	}
}

func bodyFor(t *testing.T, server *Server, household, season string, asOf time.Time, fee int64) string {
	t.Helper()
	b, ok, err := server.settlementBasis(context.Background(), "ST", household, season, asOf)
	if err != nil || !ok {
		t.Fatal(ok, err)
	}
	return fmt.Sprintf(`{"household_id":%q,"season_code":%q,"service_fee_vnd":%d,"as_of":%q,"basis_digest":%q}`, household, season, fee, asOf.Format(dateLayout), b.Digest)
}

// The repayment case: the suggestion was made at 28 November with a 30 million principal; a 10 million repayment came after.
func TestIssueRefusesWhenTheLoanFellAfterTheProposalDay(t *testing.T) {
	server, store, core := issueFixture(t)
	core.reads[loanKey("hh1", "V1", "2026-11-28")] = loanAnswer(30_000_000, 5_000_000, 4_000_000)
	body := bodyFor(t, server, "hh1", "V1", day(2026, 11, 28), 0)
	core.reads[loanKey("hh1", "V1", "2026-11-30")] = loanAnswer(20_000_000, 5_000_000, 4_000_000) // repaid; its event has not reached the ledger yet
	rec := callAction(server, issuePath, body, "accountant", "ST")
	mustStatus(t, rec, 409)
	if !strings.Contains(rec.Body.String(), "Số liệu nợ đã thay đổi") || len(store.settlements["ST"]) != 0 || len(core.audits) != 0 {
		t.Errorf("deducted a repayment twice: %s", rec.Body.String())
	}
	core.reads[loanKey("hh1", "V1", "2026-11-30")] = loanAnswer(30_000_000, 5_000_000, 3_000_000) // advances fell
	mustStatus(t, callAction(server, issuePath, body, "accountant", "ST"), 409)
	core.reads[loanKey("hh1", "V1", "2026-11-30")] = loanAnswer(30_000_000, 5_000_000, 4_000_000) // unchanged: issues
	mustStatus(t, callAction(server, issuePath, body, "accountant", "ST"), 200)
}

func TestTheDigestPinsRepaymentsDisbursementsAndAdvances(t *testing.T) {
	for _, kind := range []string{"LOAN_REPAYMENT", "LOAN_DISBURSEMENT", "ADVANCE"} {
		server, store, _ := issueFixture(t)
		body := approved(t, server, nil)
		_ = store.AddPosting(context.Background(), "ST", Posting{PostedOn: day(2026, 6, 2), Scope: "INTERNAL", Kind: kind, HouseholdID: "hh1", SeasonCode: "V1", AmountVND: 10_000_000, SourceApp: "coop-finance", SourceRef: "x:" + kind, CreatedByName: "n"})
		if rec := callAction(server, issuePath, body, "accountant", "ST"); rec.Code != 409 || len(store.settlements["ST"]) != 0 {
			t.Errorf("%s after the proposal: %d %s", kind, rec.Code, rec.Body.String())
		}
	}
}

func TestAMemberWithOnlyALoanIsSuggestedWithZeroSales(t *testing.T) {
	server, store, core := ledgerFixture(t)
	endSeason(store, "ST", "V1")
	// No season on the posting: its day (June) falls in V1, so it belongs there.
	_ = store.AddPosting(context.Background(), "ST", Posting{PostedOn: day(2026, 6, 1), Scope: "INTERNAL", Kind: "LOAN_DISBURSEMENT", HouseholdID: "hh1", HouseholdName: "Hộ hh1", AmountVND: 10_000_000, SourceApp: "coop-finance", SourceRef: "delivery:1:confirmed", CreatedByName: "n"})
	core.reads = map[string]map[string]any{loanKey("hh1", "V1", "2026-11-30"): loanAnswer(10_000_000, 1_000_000, 0)}
	got := suggestions(t, server, agentTokenFor("ST"))
	if len(got.Suggestions) != 1 || got.Suggestions[0].Labels["sales_vnd"] != "0" || got.Suggestions[0].Labels["net_vnd"] != "-11.000.000" {
		t.Fatalf("suggestions = %+v", got)
	}
	body, _ := json.Marshal(got.Suggestions[0].Payload)
	mustStatus(t, callAction(server, issuePath, string(body), "manager", "ST"), 200)
	if st := store.settlements["ST"][0]; st.SalesVND != 0 || st.NetVND != -11_000_000 || !strings.Contains(st.CreatedByName, "mã người dùng") {
		t.Errorf("settlement = %+v", st)
	}
}

func TestSuggestionCarriesItsEvidence(t *testing.T) {
	server, store, core := ledgerFixture(t)
	endSeason(store, "ST", "V1")
	for i := 0; i < 35; i++ {
		_ = store.AddPosting(context.Background(), "ST", Posting{PostedOn: day(2026, 6, 1), Scope: "INTERNAL", Kind: "SALE", HouseholdID: "hh1", HouseholdName: "Hộ hh1", SeasonCode: "V1", AmountVND: 1000, SourceApp: "dragon-fruit", SourceRef: fmt.Sprintf("ticket:T%02d:confirmed", i), CreatedByName: "n"})
	}
	core.reads = map[string]map[string]any{}
	lines := strings.Split(suggestions(t, server, agentTokenFor("ST")).Suggestions[0].Labels["evidence_refs"], "\n")
	if len(lines) != 31 || lines[0] != "ticket:T00:confirmed" || lines[30] != "… và 5 chứng từ khác" {
		t.Errorf("evidence = %d lines, first %q last %q", len(lines), lines[0], lines[len(lines)-1])
	}
}

func TestAPairThatCannotBeProposedDoesNotHoldTheSlots(t *testing.T) {
	server, store, core := ledgerFixture(t)
	endSeason(store, "ST", "V1")
	core.readErrs = map[string]error{}
	for i := 0; i < 14; i++ {
		id := fmt.Sprintf("h%02d", i)
		seed(store, "ST", id, "V1", "INTERNAL", "SALE", 1000)
		if i < 3 { // the loan read fails for the first three
			core.readErrs[loanKey(id, "V1", "2026-11-30")] = &CoreError{Status: 502}
		}
	}
	if n := len(suggestions(t, server, agentTokenFor("ST")).Suggestions); n != 10 {
		t.Errorf("suggestions = %d, the failing pairs held the slots", n)
	}
}

func TestIssueChecksTheSeasonExistsAndHasEnded(t *testing.T) {
	server, store, _ := issueFixture(t)
	_ = store.AddSeason(context.Background(), "ST", Season{Code: "V2", Name: "Vụ 2", StartsOn: day(2026, 10, 1), EndsOn: day(2027, 3, 31)})
	seed(store, "ST", "hh1", "V2", "INTERNAL", "SALE", 5)
	seed(store, "ST", "hh1", "V7", "INTERNAL", "SALE", 5)
	for _, season := range []string{"V2", "V7"} { // running, and not in the calendar
		body := fmt.Sprintf(`{"household_id":"hh1","season_code":%q,"service_fee_vnd":0,"as_of":"2026-11-30","basis_digest":%q}`, season, strings.Repeat("a", 64))
		if rec := callAction(server, issuePath, body, "accountant", "ST"); rec.Code != 409 {
			t.Errorf("%s: %d %s", season, rec.Code, rec.Body.String())
		}
	}
	if len(store.settlements["ST"]) != 0 {
		t.Error("issued for a season that is not over")
	}
}

func TestSettlementOffsetReadCarriesTheBasisDay(t *testing.T) {
	server, store, core := issueFixture(t)
	core.reads[loanKey("hh1", "V1", "2026-11-28")] = loanAnswer(30_000_000, 5_000_000, 4_000_000)
	mustStatus(t, callAction(server, issuePath, bodyFor(t, server, "hh1", "V1", day(2026, 11, 28), 0), "accountant", "ST"), 200)
	rec := relayRead(server, "/internal/reads/settlement-offset?settlement_id="+store.settlements["ST"][0].ID, "ST")
	mustStatus(t, rec, 200)
	if !strings.Contains(rec.Body.String(), `"as_of":"2026-11-28"`) || !strings.Contains(rec.Body.String(), `"issued_on":"2026-11-30"`) {
		t.Errorf("answer = %s", rec.Body.String())
	}
}

func TestASeasonInUseIsNotDeleted(t *testing.T) {
	server, store, _ := issueFixture(t)
	mustStatus(t, do(server, "POST", "/seasons/V1/delete", accountantST, nil), 409)
	if len(store.seasons["ST"]) != 1 {
		t.Error("deleted a season that postings use")
	}
}
