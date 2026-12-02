// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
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

const draftPath = "/agent/actions/settlement-draft"

func seed(store *fakeStore, htx, household, season, scope, kind string, amount int64) {
	_ = store.AddPosting(context.Background(), htx, Posting{PostedOn: day(2026, 6, 1), Scope: scope, Kind: kind, HouseholdID: household,
		HouseholdName: "Hộ " + household, SeasonCode: season, AmountVND: amount, SourceApp: "manual", CreatedByName: "n"})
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

func TestSuggestsOnlyPairsWithInternalPostingsAndNoSettlement(t *testing.T) {
	server, store, _ := ledgerFixture(t)
	seed(store, "ST", "hh1", "V1", "INTERNAL", "SALE", 100_000_000)
	seed(store, "ST", "hh1", "V1", "INTERNAL", "INTEREST", 5_000_000)
	seed(store, "ST", "hh1", "V1", "INTERNAL", "SERVICE_FEE", 2_000_000)
	seed(store, "ST", "hh2", "V1", "EXTERNAL", "SALE", 9) // external only: no pair
	seed(store, "ST", "hh3", "V1", "INTERNAL", "SALE", 7) // already settled
	seed(store, "ST", "hh4", "", "INTERNAL", "SALE", 7)   // no season on the posting
	_, _ = store.CreateSettlement(context.Background(), "ST", Settlement{HouseholdID: "hh3", SeasonCode: "V1", CreatedByName: "n"})
	got := suggestions(t, server, agentTokenFor("ST"))
	if len(got.Suggestions) != 1 {
		t.Fatalf("suggestions = %+v", got)
	}
	s := got.Suggestions[0]
	if s.Action != "settlement.draft" || s.Payload["household_id"] != "hh1" || s.Payload["season_code"] != "V1" || s.Payload["principal_vnd"] != float64(0) {
		t.Errorf("suggestion = %+v", s)
	}
	if s.Labels["household_name"] != "Hộ hh1" || s.Labels["season_code"] != "V1" || s.Labels["net_vnd"] != "93.000.000" || s.Labels["sales_vnd"] != "100.000.000" || s.Labels["interest_vnd"] != "5.000.000" ||
		s.Labels["service_fee_vnd"] != "2.000.000" || s.Labels["principal_note"] == "" {
		t.Errorf("labels = %+v", s.Labels)
	}
	if s.ReasonVI == "" || len(s.Subjects) != 1 || s.Subjects[0] != "household:hh1" {
		t.Errorf("reason or subjects = %+v", s)
	}
}

func TestSuggestionsAreCappedAtTen(t *testing.T) {
	server, store, _ := ledgerFixture(t)
	for i := 0; i < 14; i++ {
		seed(store, "ST", fmt.Sprintf("h%02d", i), "V1", "INTERNAL", "SALE", 1000)
	}
	if n := len(suggestions(t, server, agentTokenFor("ST")).Suggestions); n != 10 {
		t.Errorf("got %d", n)
	}
}

func TestSuggestionsNeverCrossCooperatives(t *testing.T) {
	server, store, _ := ledgerFixture(t)
	seed(store, "ST", "hh1", "V1", "INTERNAL", "SALE", 1000)
	seed(store, "OTHER", "hx9", "V9", "INTERNAL", "SALE", 1000)
	got := suggestions(t, server, agentTokenFor("OTHER"))
	if len(got.Suggestions) != 1 || got.Suggestions[0].Payload["household_id"] != "hx9" {
		t.Errorf("OTHER saw %+v", got)
	}
	got = suggestions(t, server, agentTokenFor("ST"))
	if len(got.Suggestions) != 1 || got.Suggestions[0].Payload["household_id"] != "hh1" {
		t.Errorf("ST saw %+v", got)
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

func TestSettlementDraftComputesFromPostingsAndIgnoresPayloadAmounts(t *testing.T) {
	server, store, _ := ledgerFixture(t)
	seed(store, "ST", "hh1", "V1", "INTERNAL", "SALE", 100_000_000)
	seed(store, "ST", "hh1", "V1", "INTERNAL", "SALE", 20_000_000)
	seed(store, "ST", "hh1", "V1", "INTERNAL", "INTEREST", 5_000_000)
	seed(store, "ST", "hh1", "V1", "INTERNAL", "SERVICE_FEE", 2_000_000)
	seed(store, "ST", "hh1", "V1", "EXTERNAL", "SALE", 999) // external: not counted
	seed(store, "ST", "hh1", "V2", "INTERNAL", "SALE", 888) // another season
	rec := callAction(server, draftPath, `{"household_id":"hh1","season_code":"V1","principal_vnd":30000000,"sales_vnd":1,"net_vnd":999999999,"interest_vnd":7}`, "accountant", "ST")
	mustStatus(t, rec, 200)
	if n := len(store.settlements["ST"]); n != 1 {
		t.Fatalf("settlements = %d", n)
	}
	st := store.settlements["ST"][0]
	if st.Status != "DRAFT" || st.SalesVND != 120_000_000 || st.InterestVND != 5_000_000 || st.ServiceFeeVND != 2_000_000 ||
		st.PrincipalVND != 30_000_000 || st.NetVND != 83_000_000 || st.HouseholdName != "Hộ hh1" {
		t.Errorf("settlement = %+v", st)
	}
}

func TestSettlementDraftIsIdempotentAndNeverTouchesIssued(t *testing.T) {
	server, store, _ := ledgerFixture(t)
	seed(store, "ST", "hh1", "V1", "INTERNAL", "SALE", 100)
	mustStatus(t, callAction(server, draftPath, `{"household_id":"hh1","season_code":"V1","principal_vnd":0}`, "manager", "ST"), 200)
	// The draft is issued; a later posting and a second approval must change nothing.
	mustStatus(t, do(server, "POST", "/settlements/"+store.settlements["ST"][0].ID+"/issue", accountantST, nil), 303)
	seed(store, "ST", "hh1", "V1", "INTERNAL", "SALE", 500)
	rec := callAction(server, draftPath, `{"household_id":"hh1","season_code":"V1","principal_vnd":99}`, "accountant", "ST")
	mustStatus(t, rec, 200)
	if len(store.settlements["ST"]) != 1 {
		t.Fatalf("second run made %d rows", len(store.settlements["ST"]))
	}
	if st := store.settlements["ST"][0]; st.Status != "ISSUED" || st.SalesVND != 100 || st.PrincipalVND != 0 {
		t.Errorf("an issued settlement was changed: %+v", st)
	}
	if !strings.Contains(rec.Body.String(), store.settlements["ST"][0].ID) {
		t.Errorf("the existing settlement is not returned: %s", rec.Body.String())
	}
}

func TestSettlementDraftRefusals(t *testing.T) {
	server, store, _ := ledgerFixture(t)
	seed(store, "ST", "hh1", "V1", "INTERNAL", "SALE", 100)
	seed(store, "OTHER", "hx9", "V1", "INTERNAL", "SALE", 100)
	cases := []struct {
		name, body, role, htx string
		want                  int
	}{
		{"negative principal", `{"household_id":"hh1","season_code":"V1","principal_vnd":-1}`, "accountant", "ST", 400},
		{"fractional principal", `{"household_id":"hh1","season_code":"V1","principal_vnd":1.5}`, "accountant", "ST", 400},
		{"text principal", `{"household_id":"hh1","season_code":"V1","principal_vnd":"5"}`, "accountant", "ST", 400},
		{"too big principal", `{"household_id":"hh1","season_code":"V1","principal_vnd":10000000001}`, "accountant", "ST", 400},
		{"missing principal", `{"household_id":"hh1","season_code":"V1"}`, "accountant", "ST", 400},
		{"unknown household", `{"household_id":"nobody","season_code":"V1","principal_vnd":0}`, "accountant", "ST", 404},
		{"other cooperative's household", `{"household_id":"hx9","season_code":"V1","principal_vnd":0}`, "accountant", "ST", 404},
		{"no postings in that season", `{"household_id":"hh1","season_code":"V7","principal_vnd":0}`, "accountant", "ST", 404},
		{"bad season", `{"household_id":"hh1","season_code":"a b","principal_vnd":0}`, "accountant", "ST", 400},
		{"missing household", `{"season_code":"V1","principal_vnd":0}`, "accountant", "ST", 400},
		{"not json", `x`, "accountant", "ST", 400},
		{"officer may not approve", `{"household_id":"hh1","season_code":"V1","principal_vnd":0}`, "officer", "ST", 401},
	}
	for _, c := range cases {
		rec := callAction(server, draftPath, c.body, c.role, c.htx)
		if rec.Code != c.want {
			t.Errorf("%s: %d %s", c.name, rec.Code, rec.Body.String())
		}
		if c.want == 404 || c.want == 400 {
			if !strings.Contains(rec.Body.String(), "message_vi") {
				t.Errorf("%s: no message_vi: %s", c.name, rec.Body.String())
			}
		}
	}
	if len(store.settlements["ST"])+len(store.settlements["OTHER"]) != 0 {
		t.Error("a refused action created a settlement")
	}
}

func TestActionRouteRefusesPeopleAndTheAgent(t *testing.T) {
	server, store, _ := ledgerFixture(t)
	seed(store, "ST", "hh1", "V1", "INTERNAL", "SALE", 100)
	for _, token := range []string{managerST, accountantST, agentTokenFor("ST")} {
		req := httptest.NewRequest("POST", draftPath, strings.NewReader(`{"household_id":"hh1","season_code":"V1"}`))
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

func TestSettlementDraftAllowsANegativeNet(t *testing.T) {
	server, store, _ := ledgerFixture(t)
	seed(store, "ST", "hh1", "V1", "INTERNAL", "SALE", 100)
	mustStatus(t, callAction(server, draftPath, `{"household_id":"hh1","season_code":"V1","principal_vnd":500}`, "accountant", "ST"), 200)
	if st := store.settlements["ST"][0]; st.NetVND != -400 {
		t.Errorf("net = %d", st.NetVND)
	}
}
