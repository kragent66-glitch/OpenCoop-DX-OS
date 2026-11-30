// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"bytes"
	"io"
	"log"
	"os"
	"strings"
	"testing"
	"time"
)

func agentToken(sub, htx, azp string, roles ...string) string {
	return "Bearer " + jwt(map[string]any{"sub": sub, "htx_code": htx, "azp": azp, "realm_access": map[string]any{"roles": roles}})
}

var agentST = agentToken("agent-st", "ST", "dxos-agent-ST", "agent")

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

func TestActionNotifiesManagersAndOfficersWithOneCall(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Name: "Ao 1", Active: true}}
	mustStatus(t, actionRequest(server, `{"pond_code":"A1"}`, "manager", "ST"), 200)
	if len(core.notified) != 1 {
		t.Fatalf("notified = %+v, want one call", core.notified)
	}
	n := core.notified[0]
	if n.who.Htx != "ST" || n.who.Authorization != "" {
		t.Errorf("core called as %+v, want app mode for ST", n.who)
	}
	if len(n.n.Roles) != 2 || n.n.Roles[0] != "manager" || n.n.Roles[1] != "officer" || n.n.Title == "" || n.n.Body == "" || n.n.Link != "" {
		t.Errorf("notification = %+v", n.n)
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

func TestWorkerAndActionMatchTheManifest(t *testing.T) {
	manifest, err := os.ReadFile("app.yaml")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"name: " + lowOxygenAction, "path: /agent/actions/notify-low-oxygen", "path: /agent/pond-watch", "every_minutes: 30",
		"on: [telemetry.reading.threshold_crossed]", "version: 0.2.0", `core: ">=1.35.0"`} {
		if !strings.Contains(string(manifest), want) {
			t.Errorf("app.yaml lacks %q", want)
		}
	}
}

func TestPondWatchAnswersBadGatewayWhenNoPondCouldBeRead(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}, "A2": {Code: "A2", Active: true}, "A3": {Code: "A3", Active: false}}
	core.failReads = map[string]bool{"A1": true, "A2": true}
	rec := do(server, "GET", "/agent/pond-watch", agentST, nil)
	mustStatus(t, rec, 502)
	contains(t, rec, "message_vi")
}

func TestPondWatchKeepsWhatItHasWhenSomePondsFail(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}, "A2": {Code: "A2", Active: true}}
	core.failReads = map[string]bool{"A1": true}
	core.readings = map[string][]Reading{"A2/dissolved_oxygen": lowOxygen(1)}
	rec := do(server, "GET", "/agent/pond-watch", agentST, nil)
	mustStatus(t, rec, 200)
	var got suggestions
	decodeJSON(t, rec, &got)
	if len(got.Suggestions) != 1 || got.Suggestions[0].Payload["pond_code"] != "A2" {
		t.Errorf("suggestions = %+v", got.Suggestions)
	}
}

func TestPondWatchWithNoActivePondAnswersEmptyAndOK(t *testing.T) {
	server, store, _ := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A3": {Code: "A3", Active: false}}
	rec := do(server, "GET", "/agent/pond-watch", agentST, nil)
	mustStatus(t, rec, 200)
	var got suggestions
	decodeJSON(t, rec, &got)
	if got.Suggestions == nil || len(got.Suggestions) != 0 {
		t.Errorf("suggestions = %#v", got.Suggestions)
	}
}

func TestPondWatchAnswersBadGatewayWithinItsDeadlineWhenTheCoreHangs(t *testing.T) {
	server, store, core := newTestServer(t)
	server.cfg.WorkerTimeout = 100 * time.Millisecond
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}, "A2": {Code: "A2", Active: true}}
	core.delay = 10 * time.Second
	start := time.Now()
	rec := do(server, "GET", "/agent/pond-watch", agentST, nil)
	if took := time.Since(start); took > 3*time.Second {
		t.Errorf("took %v", took)
	}
	mustStatus(t, rec, 502)
}

func TestPondWatchReadsAtMostFourPondsAtATime(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{}
	for _, code := range []string{"P01", "P02", "P03", "P04", "P05", "P06", "P07", "P08", "P09"} {
		store.ponds["ST"][code] = Pond{Code: code, Active: true}
	}
	core.trackConcurrency = true
	mustStatus(t, do(server, "GET", "/agent/pond-watch", agentST, nil), 200)
	if core.peak < 2 || core.peak > watchParallel {
		t.Errorf("peak of simultaneous reads = %d, want between 2 and %d", core.peak, watchParallel)
	}
}

func TestWorkerNeedsTheAgentClient(t *testing.T) {
	server, store, _ := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	mustStatus(t, do(server, "GET", "/agent/pond-watch", agentST, nil), 200)
	// The role alone is not enough: the token must come from the agent's client, as the gateway checks.
	for name, token := range map[string]string{
		"no azp":         agentToken("a", "ST", "", "agent"),
		"a person's web": agentToken("a", "ST", "dxos-web", "agent"),
		"azp near miss":  agentToken("a", "ST", "dxos-agent", "agent"),
		"no agent role":  agentToken("a", "ST", "dxos-agent-ST", "manager"),
	} {
		if rec := do(server, "GET", "/agent/pond-watch", token, nil); rec.Code != 403 {
			t.Errorf("%s: status %d, want 403", name, rec.Code)
		}
	}
}

// The deadline ends the run after the first group of ponds: the ones never started count as failed and are logged.
func TestPondWatchCountsPondsNotReachedWhenTheDeadlineEndsTheRun(t *testing.T) {
	server, store, core := newTestServer(t)
	server.cfg.WorkerTimeout = 100 * time.Millisecond
	store.ponds["ST"] = map[string]Pond{}
	core.readings = map[string][]Reading{}
	for _, code := range []string{"P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8", "P9"} {
		store.ponds["ST"][code] = Pond{Code: code, Active: true}
		core.readings[code+"/dissolved_oxygen"] = lowOxygen(1)
	}
	core.hangAfter = 4 // the first group of four answers, every later read waits for the deadline
	var logs bytes.Buffer
	log.SetOutput(&logs)
	defer log.SetOutput(io.Discard)
	rec := do(server, "GET", "/agent/pond-watch", agentST, nil)
	mustStatus(t, rec, 200)
	var got suggestions
	decodeJSON(t, rec, &got)
	if len(got.Suggestions) != 4 {
		t.Errorf("suggestions = %d, want the four of the first group", len(got.Suggestions))
	}
	if !strings.Contains(logs.String(), "9 ponds, read 4, failed 5 (not reached: 1)") {
		t.Errorf("log = %q", logs.String())
	}
}

// ---- event mode: the worker called for one threshold event (docs/miniapps.md, "Worker theo sự kiện") ----

const watchEvent = "/agent/pond-watch?event_id=7&topic=telemetry.reading.threshold_crossed&subject=pond%3AA1"

// readingsAt gives readings newest first, as the core does: each value is taken that many minutes before testNow.
func readingsAt(pairs ...[2]float64) []Reading {
	var out []Reading
	for _, p := range pairs {
		out = append(out, Reading{Sensor: "dissolved_oxygen", TS: testNow.Add(-time.Duration(p[1]) * time.Minute), Value: p[0]})
	}
	return out
}

func watchBody(t *testing.T, server *Server, path string) suggestions {
	t.Helper()
	rec := do(server, "GET", path, agentST, nil)
	mustStatus(t, rec, 200)
	var got suggestions
	decodeJSON(t, rec, &got)
	return got
}

func TestEventModeJudgesTheNewestReadingWhereTheScheduleAveragesTheHour(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	core.readings = map[string][]Reading{"A1/dissolved_oxygen": readingsAt([2]float64{3.2, 0}, [2]float64{6.0, 50})} // average 4.6

	event := watchBody(t, server, watchEvent)
	if len(event.Suggestions) != 1 {
		t.Fatalf("event mode: suggestions = %+v, want one", event.Suggestions)
	}
	s := event.Suggestions[0]
	if s.Action != "notify_low_oxygen" || s.Payload["pond_code"] != "A1" || len(s.Payload) != 1 || s.Subjects[0] != "A1" || s.Labels["avg_do"] != "3.2" || s.Reason == "" {
		t.Errorf("event suggestion = %+v", s)
	}
	if schedule := watchBody(t, server, "/agent/pond-watch"); len(schedule.Suggestions) != 0 {
		t.Errorf("schedule: suggestions = %+v, want none for an average of 4.6", schedule.Suggestions)
	}
}

func TestEventModeIgnoresTheOrderOfTheAnswerAndTheOtherPonds(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}, "A2": {Code: "A2", Active: true}}
	core.readings = map[string][]Reading{
		"A1/dissolved_oxygen": readingsAt([2]float64{6.0, 50}, [2]float64{3.2, 1}), // oldest first: the newest is still 3.2
		"A2/dissolved_oxygen": readingsAt([2]float64{1.0, 0}),
	}
	got := watchBody(t, server, watchEvent)
	if len(got.Suggestions) != 1 || got.Suggestions[0].Payload["pond_code"] != "A1" {
		t.Errorf("suggestions = %+v", got.Suggestions)
	}
	if len(core.readingCall) != 1 {
		t.Errorf("readings calls = %d, want one pond read", len(core.readingCall))
	}
}

func TestEventModeSuggestsNothingWhenTheNewestReadingIsBackInRange(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	core.readings = map[string][]Reading{"A1/dissolved_oxygen": readingsAt([2]float64{4.0, 0}, [2]float64{2.0, 10})} // exactly 4 is fine
	if got := watchBody(t, server, watchEvent); got.Suggestions == nil || len(got.Suggestions) != 0 {
		t.Errorf("suggestions = %#v, want an empty list", got.Suggestions)
	}
}

func TestEventModeDoesNotJudgeAReadingOlderThanAnHour(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	core.readings = map[string][]Reading{"A1/dissolved_oxygen": readingsAt([2]float64{1.0, 61})}
	if got := watchBody(t, server, watchEvent); len(got.Suggestions) != 0 {
		t.Errorf("suggestions = %+v", got.Suggestions)
	}
	core.readings = map[string][]Reading{"A1/dissolved_oxygen": readingsAt([2]float64{1.0, 60})}
	if got := watchBody(t, server, watchEvent); len(got.Suggestions) != 1 {
		t.Errorf("a reading 60 minutes old still counts: %+v", got.Suggestions)
	}
}

func TestEventModeWithAPondThatIsNotActiveInThisCooperativeSuggestsNothing(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"OLD": {Code: "OLD", Active: false}}
	store.ponds["TC"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	core.readings = map[string][]Reading{"A1/dissolved_oxygen": readingsAt([2]float64{1.0, 0})}
	for _, subject := range []string{"pond%3AOLD", "pond%3AA1", "pond%3AZZ"} {
		if got := watchBody(t, server, "/agent/pond-watch?event_id=1&subject="+subject); len(got.Suggestions) != 0 {
			t.Errorf("%s: suggestions = %+v", subject, got.Suggestions)
		}
	}
	if len(core.readingCall) != 0 {
		t.Error("the core was read for a pond that is not active here")
	}
}

func TestEventModeRefusesASubjectThatIsNotAPond(t *testing.T) {
	server, _, _ := newTestServer(t)
	for _, subject := range []string{"tank%3AA1", "A1", "pond%3A", "pond%3Aa%2Fb", "pond%3AA1%0A", "%3AA1"} {
		rec := do(server, "GET", "/agent/pond-watch?subject="+subject, agentST, nil)
		mustStatus(t, rec, 400)
		contains(t, rec, "message_vi")
	}
}

func TestEventModeAnswersBadGatewayWhenTheCoreFailsSoTheAgentRecordsAFailedRun(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	core.failReads = map[string]bool{"A1": true}
	mustStatus(t, do(server, "GET", watchEvent, agentST, nil), 502)
}

func TestEventModeNeverActsAndIsForTheAgentOnly(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	core.readings = map[string][]Reading{"A1/dissolved_oxygen": readingsAt([2]float64{1.0, 0})}
	mustStatus(t, do(server, "GET", watchEvent, managerST, nil), 403)
	mustStatus(t, do(server, "GET", watchEvent, "", nil), 401)
	do(server, "GET", watchEvent, agentST, nil)
	if len(core.notified) != 0 || len(core.audits) != 0 {
		t.Error("the worker acted instead of only suggesting")
	}
}
