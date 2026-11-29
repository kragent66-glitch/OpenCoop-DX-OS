// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"testing"
	"time"
)

var agentST = userToken("agent-st", "", "ST", "agent")

type suggestions struct {
	Suggestions []struct {
		Action   string            `json:"action"`
		Payload  map[string]any    `json:"payload"`
		Labels   map[string]string `json:"labels"`
		Reason   string            `json:"reason_vi"`
		Subjects []string          `json:"subjects"`
	} `json:"suggestions"`
}

func lowOxygen(values ...float64) []Reading {
	var out []Reading
	for _, v := range values {
		out = append(out, Reading{Sensor: "dissolved_oxygen", TS: testNow, Value: v})
	}
	return out
}

func TestPondWatchSuggestsForAnAverageUnderFour(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}, "A2": {Code: "A2", Active: true}, "A3": {Code: "A3", Active: false}}
	core.readings = map[string][]Reading{
		"A1/dissolved_oxygen": lowOxygen(3.0, 4.0, 2.0), // average 3
		"A2/dissolved_oxygen": lowOxygen(4.0, 5.0),      // average 4.5
		"A3/dissolved_oxygen": lowOxygen(1.0),           // stopped: not watched
	}
	rec := do(server, "GET", "/agent/pond-watch", agentST, nil)
	mustStatus(t, rec, 200)
	var got suggestions
	decodeJSON(t, rec, &got)
	if len(got.Suggestions) != 1 {
		t.Fatalf("suggestions = %+v", got.Suggestions)
	}
	s := got.Suggestions[0]
	if s.Action != "notify_low_oxygen" || s.Payload["pond_code"] != "A1" || len(s.Payload) != 1 || len(s.Subjects) != 1 || s.Subjects[0] != "A1" || s.Labels["avg_do"] != "3.0" || s.Reason == "" {
		t.Errorf("suggestion = %+v", s)
	}
}

func TestPondWatchWithoutReadingsSuggestsNothing(t *testing.T) {
	server, store, _ := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	rec := do(server, "GET", "/agent/pond-watch", agentST, nil)
	mustStatus(t, rec, 200)
	var got suggestions
	decodeJSON(t, rec, &got)
	if got.Suggestions == nil || len(got.Suggestions) != 0 {
		t.Errorf("suggestions = %#v, want an empty list", got.Suggestions)
	}
}

func TestPondWatchTakesTheCooperativeFromTheAgentClaimOnly(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	store.ponds["TC"] = map[string]Pond{"B1": {Code: "B1", Active: true}}
	core.readings = map[string][]Reading{"A1/dissolved_oxygen": lowOxygen(1), "B1/dissolved_oxygen": lowOxygen(1)}
	rec := do(server, "GET", "/agent/pond-watch?htx=TC&htx_code=TC", agentST, nil, "X-Dxos-Htx", "TC")
	mustStatus(t, rec, 200)
	var got suggestions
	decodeJSON(t, rec, &got)
	if len(got.Suggestions) != 1 || got.Suggestions[0].Payload["pond_code"] != "A1" {
		t.Errorf("suggestions = %+v", got.Suggestions)
	}
	for _, who := range core.readingCall {
		if who.Htx != "ST" || who.Authorization != "" {
			t.Errorf("core called as %+v, want app mode for ST", who)
		}
	}
	if len(core.readingCall) == 0 {
		t.Error("the worker read nothing")
	}
}

func TestPondWatchIsForTheAgentOnly(t *testing.T) {
	server, _, _ := newTestServer(t)
	mustStatus(t, do(server, "GET", "/agent/pond-watch", managerST, nil), 403)
	mustStatus(t, do(server, "GET", "/agent/pond-watch", "", nil), 401)
}

func TestPondWatchLooksAtTheLastHourAndNeverActs(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	core.readings = map[string][]Reading{"A1/dissolved_oxygen": lowOxygen(1)}
	do(server, "GET", "/agent/pond-watch", agentST, nil)
	if len(core.notified) != 0 || len(core.audits) != 0 {
		t.Error("the worker acted instead of only suggesting")
	}
}

func TestPondWatchSuggestsAtMostTen(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{}
	core.readings = map[string][]Reading{}
	for _, code := range []string{"P01", "P02", "P03", "P04", "P05", "P06", "P07", "P08", "P09", "P10", "P11", "P12"} {
		store.ponds["ST"][code] = Pond{Code: code, Active: true}
		core.readings[code+"/dissolved_oxygen"] = lowOxygen(1)
	}
	var got suggestions
	decodeJSON(t, do(server, "GET", "/agent/pond-watch", agentST, nil), &got)
	if len(got.Suggestions) != 10 {
		t.Errorf("suggestions = %d, want 10", len(got.Suggestions))
	}
}

var actorToken = "Bearer " + jwt(map[string]any{"sub": "svc", "azp": "dxos-apps-actor"})

func TestActionNotifiesManagersAndOfficersOfTheApproversCooperative(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Name: "Ao 1", Active: true}}
	req := actionRequest(server, `{"pond_code":"A1"}`, "manager", "ST")
	mustStatus(t, req, 200)
	if len(core.notified) != 2 {
		t.Fatalf("notified = %+v", core.notified)
	}
	links := map[string]bool{}
	for _, n := range core.notified {
		if n.who.Htx != "ST" || n.who.Authorization != "" {
			t.Errorf("core called as %+v, want app mode for ST", n.who)
		}
		links[n.n.Link] = true
		if len(n.n.Roles) != 1 || n.n.Title == "" || n.n.Body == "" {
			t.Errorf("notification = %+v", n.n)
		}
	}
	if !links["/manager/apps/shrimp-farm/ponds/A1"] || !links["/officer/apps/shrimp-farm/ponds/A1"] {
		t.Errorf("links = %v", links)
	}
}

func TestActionRefusesWhoIsNotTheApprover(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	// A signed-in manager that calls the action directly, with no approved proposal: refused.
	rec := do(server, "POST", "/agent/actions/notify-low-oxygen", managerST, nil)
	mustStatus(t, rec, 403)
	// The actor token with no valid acting headers: refused.
	rec = do(server, "POST", "/agent/actions/notify-low-oxygen", actorToken, nil)
	mustStatus(t, rec, 401)
	if len(core.notified) != 0 {
		t.Error("a notification was sent")
	}
}

func TestActionRevalidatesThePayloadAndThePond(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}, "OLD": {Code: "OLD", Active: false}}
	store.ponds["TC"] = map[string]Pond{"T1": {Code: "T1", Active: true}}
	for body, want := range map[string]int{
		`{"pond_code":"A1","extra":1}`: 400,
		`{}`:                           400,
		`{"pond_code":"a/b"}`:          400,
		`{"pond_code":7}`:              400,
		`not json`:                     400,
		`{"pond_code":"ZZ"}`:           404,
		`{"pond_code":"OLD"}`:          404,
		`{"pond_code":"T1"}`:           404, // a pond of another cooperative
	} {
		rec := actionRequest(server, body, "manager", "ST")
		mustStatus(t, rec, want)
		contains(t, rec, "message_vi")
	}
	if len(core.notified) != 0 {
		t.Error("a notification was sent")
	}
}

func TestActionAnswersAFailureOfTheCoreWithAMessage(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	core.failNotify = errNoCore
	rec := actionRequest(server, `{"pond_code":"A1"}`, "officer", "ST")
	mustStatus(t, rec, 424)
	contains(t, rec, "message_vi")
}

func TestWorkerAndActionStayWithinTheManifestBounds(t *testing.T) {
	if lowOxygenWindow != 60*time.Minute || maxSuggestions != 10 {
		t.Errorf("window %v, max %d", lowOxygenWindow, maxSuggestions)
	}
}
