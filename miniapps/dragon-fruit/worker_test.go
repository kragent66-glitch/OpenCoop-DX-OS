// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"
)

var agentToken = "Bearer " + jwt(map[string]any{"sub": "svc-agent", "htx_code": "BT", "azp": "dxos-agent-BT", "realm_access": map[string]any{"roles": []string{"agent"}}})

func actor(role string) []string {
	return []string{"X-Dxos-Acting-Sub", "m1", "X-Dxos-Acting-Role", role, "X-Dxos-Acting-Htx", "BT"}
}

var actorToken = "Bearer " + jwt(map[string]any{"sub": "svc-actor", "azp": "dxos-apps-actor"})

func suggestionsOf(t *testing.T, body []byte) []suggestion {
	t.Helper()
	var answer struct {
		Suggestions []suggestion `json:"suggestions"`
	}
	if err := json.Unmarshal(body, &answer); err != nil {
		t.Fatalf("%v: %s", err, body)
	}
	return answer.Suggestions
}

// seeded is the BT demo of seed.go, made through the fake store and core.
func seeded(t *testing.T) (*Server, *fakeStore, *fakeCore) {
	t.Helper()
	server, store, core := newTestServer(t)
	if _, err := seedDemo(bg, store, core, "BT", testNow); err != nil {
		t.Fatal(err)
	}
	return server, store, core
}

func TestWorkerSuggestsColdRoomHarvestAndExpiryOncePerDay(t *testing.T) {
	server, store, core := seeded(t)
	core.coldLatest = map[string]ColdLatest{"KL-01": {Temperature: sample(9.2, 3*time.Minute)}}
	_ = store.SaveFacility(bg, "BT", Facility{Code: "OLD-PHC", Name: "Cơ sở cũ", ValidTo: day("2026-12-20")})
	rec := do(server, "GET", "/agent/orchard-and-cold-watch", agentToken, nil)
	mustStatus(t, rec, http.StatusOK)
	got := map[string]suggestion{}
	for _, s := range suggestionsOf(t, rec.Body.Bytes()) {
		key := s.Action + "/" + strings.Join(s.Subjects, ",")
		if market, ok := s.Payload["market"].(string); ok {
			key = s.Action + "/" + market
		}
		got[key] = s
	}
	cold, ok := got[actionColdRoom+"/KL-01"]
	if !ok || cold.Payload["cold_room_code"] != "KL-01" || cold.Labels["temperature"] != "9.2" {
		t.Errorf("cold room suggestion: %+v", got)
	}
	// Orchard A was sprayed 10 days ago (CN 14, EU 21): not ready. B (no spray, harvest in 3 days) is. C (no spray, harvesting)
	// has a growing-area code for VN only, so it is not announced for CN or EU.
	for _, market := range []string{"CN", "EU"} {
		s, ok := got[actionHarvestReady+"/"+market]
		if !ok || strings.Join(s.Subjects, ",") != "B" || s.Labels["orchards"] != "B" {
			t.Errorf("%s harvest suggestion: %+v", market, got)
		}
	}
	if _, ok := got[actionCodeExpiry+"/OLD-PHC"]; !ok {
		t.Errorf("expiry suggestion: %+v", got)
	}
	if core.latestCalls[0].Htx != "BT" || core.latestCalls[0].Authorization != "" {
		t.Errorf("the worker called the core as %+v, want app mode", core.latestCalls[0])
	}
	// The same alerts are not suggested again the same day.
	again := suggestionsOf(t, do(server, "GET", "/agent/orchard-and-cold-watch", agentToken, nil).Body.Bytes())
	if len(again) != 0 {
		t.Errorf("suggested again: %+v", again)
	}
}

func TestWorkerIsTheAgentsOnly(t *testing.T) {
	server, _, _ := seeded(t)
	mustStatus(t, do(server, "GET", "/agent/orchard-and-cold-watch", manager, nil), http.StatusForbidden)
	mustStatus(t, do(server, "GET", "/agent/orchard-and-cold-watch", actorToken, nil, actor("manager")...), http.StatusForbidden)
}

func TestWorkerSaysWhenItIsBlind(t *testing.T) {
	server, _, core := seeded(t)
	core.failLatest = errNoCore
	// The harvest and expiry checks still answer, so the run is not blind the first time.
	mustStatus(t, do(server, "GET", "/agent/orchard-and-cold-watch", agentToken, nil), http.StatusOK)
	// The second run has nothing new to say and cannot read the rooms: a failed run.
	mustStatus(t, do(server, "GET", "/agent/orchard-and-cold-watch", agentToken, nil), http.StatusBadGateway)
}

func TestActionsRunOnlyAfterApproval(t *testing.T) {
	server, _, core := seeded(t)
	body := `{"cold_room_code":"KL-01"}`
	mustStatus(t, doBody(server, "POST", "/agent/actions/notify-cold-room", manager, "application/json", body), http.StatusForbidden)
	rec := doBody(server, "POST", "/agent/actions/notify-cold-room", actorToken, "application/json", body, actor("officer")...)
	mustStatus(t, rec, http.StatusOK)
	if len(core.notified) != 1 || core.notified[0].who.Htx != "BT" || !strings.Contains(core.notified[0].n.Title, "KL-01") {
		t.Errorf("notified = %+v", core.notified)
	}
	mustStatus(t, doBody(server, "POST", "/agent/actions/notify-cold-room", actorToken, "application/json", `{"cold_room_code":"KL-01","x":1}`, actor("officer")...), http.StatusBadRequest)
	mustStatus(t, doBody(server, "POST", "/agent/actions/notify-cold-room", actorToken, "application/json", `{"cold_room_code":"NOPE"}`, actor("officer")...), http.StatusNotFound)
}

func TestHarvestAndExpiryActions(t *testing.T) {
	server, store, core := seeded(t)
	rec := doBody(server, "POST", "/agent/actions/notify-harvest-ready", actorToken, "application/json", `{"market":"CN"}`, actor("manager")...)
	mustStatus(t, rec, http.StatusOK)
	if !strings.Contains(core.notified[0].n.Body, "Vườn B") || strings.Contains(core.notified[0].n.Body, "A,") {
		t.Errorf("body = %q", core.notified[0].n.Body)
	}
	_ = store.SaveGrowingArea(bg, "BT", GrowingArea{Code: "BT-HTN-001", AllowedMarkets: []string{"CN", "EU"}, ValidFrom: day("2026-01-01"), ValidTo: day("2026-12-15")})
	rec = doBody(server, "POST", "/agent/actions/notify-code-expiry", actorToken, "application/json", `{"kind":"puc","code":"BT-HTN-001"}`, actor("manager")...)
	mustStatus(t, rec, http.StatusOK)
	if last := core.notified[len(core.notified)-1]; last.n.Roles[0] != "manager" || !strings.Contains(last.n.Body, "15/12/2026") {
		t.Errorf("expiry notice = %+v", last)
	}
	mustStatus(t, doBody(server, "POST", "/agent/actions/notify-code-expiry", actorToken, "application/json", `{"kind":"xyz","code":"A"}`, actor("manager")...), http.StatusBadRequest)
	core.failNotify = &CoreError{Status: http.StatusTooManyRequests, Code: "RATE_LIMITED"}
	rec = doBody(server, "POST", "/agent/actions/notify-harvest-ready", actorToken, "application/json", `{"market":"EU"}`, actor("manager")...)
	mustStatus(t, rec, http.StatusFailedDependency)
	mustContain(t, rec, "30 thông báo mỗi giờ")
}
