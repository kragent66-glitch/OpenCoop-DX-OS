// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"net/url"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"
)

var actorToken = "Bearer " + jwt(map[string]any{"sub": "svc", "azp": "dxos-apps-actor"})
var agentToken = "Bearer " + jwt(map[string]any{"sub": "ag", "htx_code": "MX", "azp": "dxos-agent-MX", "realm_access": map[string]any{"roles": []string{"agent"}}})

const draftAt = "2026-12-01T03:00:00Z"

// seededDemo is the demo data of the cooperative MX at the test clock (2026-12-01): R2 tillers tomorrow.
func seededDemo(t *testing.T) (*Server, *fakeStore, *fakeCore) {
	t.Helper()
	server, store, core := newTestServer(t)
	if _, err := store.Seed(context.Background(), "MX", "2026-12-01"); err != nil {
		t.Fatal(err)
	}
	return server, store, core
}

// requested gives the headers of an actor call: the approver and, when sub is set, the sender of the draft.
func requested(approverRole, sub, role, at string) []string {
	h := []string{"X-Dxos-Acting-Sub", "boss-1", "X-Dxos-Acting-Role", approverRole, "X-Dxos-Acting-Htx", "MX"}
	if sub != "" {
		h = append(h, "X-Dxos-Requested-By-Sub", sub, "X-Dxos-Requested-By-Name", url.PathEscape("Nguyễn Thị Hoa & Co"), "X-Dxos-Requested-By-Role", role, "X-Dxos-Requested-At", at)
	}
	return h
}

func doJSON(server *Server, method, path, authorization, body string, extra ...string) *httptest.ResponseRecorder {
	if body == "" {
		return doRaw(server, method, path, authorization, "", "", extra...)
	}
	return doRaw(server, method, path, authorization, "application/json", body, extra...)
}

func postJSON(server *Server, path, token, body string, extra ...string) *httptest.ResponseRecorder {
	return doJSON(server, "POST", path, token, body, extra...)
}

func checkAt(server *Server, plot string, extra ...string) (bool, string) {
	rec := doJSON(server, "GET", "/agent/checks/plot_awd?plot_code="+url.QueryEscape(plot)+"&level_cm=-5", actorToken, "", extra...)
	var answer struct {
		OK     bool   `json:"ok"`
		Reason string `json:"reason_vi"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &answer)
	if rec.Code != 200 {
		return false, fmt.Sprintf("status %d", rec.Code)
	}
	return answer.OK, answer.Reason
}

// The two actions are low risk and carry no food_safety: rice has no pre-harvest gate in 0.1.0 (decision 15 of the spec).
func TestManifestActionsAreLowRiskWithoutFoodSafety(t *testing.T) {
	data, err := os.ReadFile("app.yaml")
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	for _, name := range []string{"record_water_level", "notify_stage_due"} {
		start := strings.Index(text, "- name: "+name)
		if start < 0 {
			t.Fatalf("action %s is not in the manifest", name)
		}
		block := text[start+1:]
		if next := regexp.MustCompile(`\n    - name: |\n  workers:`).FindStringIndex(block); next != nil {
			block = block[:next[0]]
		}
		for _, want := range []string{"risk: low", "money: false"} {
			if !strings.Contains(block, want) {
				t.Errorf("%s lacks %q", name, want)
			}
		}
		if strings.Contains(block, "food_safety") {
			t.Errorf("%s declares food_safety", name)
		}
	}
	for _, want := range []string{"checks_path: /agent/checks", "name: season-watch", "every_minutes: 1440", "id: overview", "plot_awd", "level_cm: { min: -40, max: 30"} {
		if !strings.Contains(text, want) {
			t.Errorf("app.yaml lacks %q", want)
		}
	}
	if !strings.Contains(text, `core: ">=1.45.0"`) {
		t.Error("the core floor must stay >=1.45.0 (the strategy: block needs it)")
	}
	if !strings.Contains(text, "{planned_on_vi}") {
		t.Error("preview_vi must use the dd/mm/yyyy label")
	}
}

func TestPlotAwdCheck(t *testing.T) {
	server, _, _ := seeded(t)
	if ok, reason := checkAt(server, "R1", requested("manager", "", "", "")...); !ok || reason != "" {
		t.Errorf("R1 with no reading = %v %q", ok, reason)
	}
	mustStatus(t, do(server, "POST", "/water", officer, waterForm("R1", "2026-12-01", "-5")), 303)
	if ok, reason := checkAt(server, "R1", requested("manager", "", "", "")...); ok || !strings.Contains(reason, "R1") {
		t.Errorf("R1 after a reading = %v %q", ok, reason)
	}
	// a plot outside AWD, a stopped plot, a missing plot, a bad code
	if err := server.store.SavePlot(context.Background(), "MX", Plot{Code: "R5", Name: "x", Rotation: "RICE_ONLY"}); err != nil {
		t.Fatal(err)
	}
	if err := server.store.SavePlot(context.Background(), "MX", Plot{Code: "R6", Name: "x", AWDEnrolled: true, Rotation: "RICE_ONLY"}); err != nil {
		t.Fatal(err)
	}
	_ = server.store.DeactivatePlot(context.Background(), "MX", "R6")
	for plot, want := range map[string]bool{"R5": false, "R6": false, "NOPE": false, "bad code!": false, "": false, "R2": true} {
		if ok, reason := checkAt(server, plot, requested("officer", "", "", "")...); ok != want || (!ok && reason == "") {
			t.Errorf("%q = %v %q", plot, ok, reason)
		}
	}
	// every starter role and the accountant may ask; a user token is no actor token
	for _, role := range []string{"farmer", "accountant"} {
		if ok, _ := checkAt(server, "R2", requested(role, "", "", "")...); !ok {
			t.Errorf("acting role %s was refused on a check", role)
		}
	}
	mustStatus(t, doJSON(server, "GET", "/agent/checks/plot_awd?plot_code=R1", manager, ""), 403)
}

// The day of the check is the Vietnam day of Requested-At when the four headers are valid, else today.
func TestPlotAwdCheckUsesTheDayOfTheDraft(t *testing.T) {
	server, store, _ := seeded(t)
	if _, err := store.AddReading(context.Background(), "MX", ReadingInput{PlotCode: "R1", MeasuredOn: "2026-12-02", LevelCm: 1, Source: "form"}, "2026-12-02", nil); err != nil {
		t.Fatal(err)
	}
	// 17:35 UTC on 1 December is already 2 December in Vietnam: the draft of 17:30 UTC is judged on 2 December, where R1 has a reading.
	server.cfg.Now = func() time.Time { return time.Date(2026, 12, 1, 17, 35, 0, 0, time.UTC) }
	if ok, _ := checkAt(server, "R1", requested("manager", "officer-9", "officer", "2026-12-01T17:30:00Z")...); ok {
		t.Error("R1 has a reading on the Vietnam day 2 December")
	}
	if ok, _ := checkAt(server, "R1", requested("manager", "", "", "")...); ok {
		t.Error("without a draft the check must use today, 2 December")
	}
	// a draft older than 3 days would be refused at approval: the sender hears it now
	if ok, reason := checkAt(server, "R2", requested("manager", "officer-9", "officer", "2026-11-28T03:00:00Z")...); ok || !strings.Contains(reason, "Ngày đo phải từ 29/11/2026 đến 02/12/2026") {
		t.Errorf("a draft 4 days old = %v %q", ok, reason)
	}
	// broken headers fall back to today
	if ok, _ := checkAt(server, "R2", requested("manager", "officer-9", "officer", "yesterday")...); !ok {
		t.Error("broken Requested-At did not fall back to today")
	}
}

// For a farmer sender the check applies the ownership rule of the action, so the draft fails before the approver presses approve.
func TestPlotAwdCheckAppliesTheFarmerScope(t *testing.T) {
	server, _, _ := seeded(t)
	draft := func(plot, sub string) (bool, string) {
		return checkAt(server, plot, requested("manager", sub, "farmer", draftAt)...)
	}
	if ok, reason := draft("R1", "farmer-1"); !ok || reason != "" {
		t.Errorf("own plot = %v %q", ok, reason)
	}
	if ok, reason := draft("R3", "farmer-1"); ok || !strings.Contains(reason, "hộ mình") {
		t.Errorf("another household's plot = %v %q", ok, reason)
	}
	if ok, reason := draft("R2", "farmer-1"); ok || reason == "" { // a plot with no account
		t.Errorf("plot without an account = %v %q", ok, reason)
	}
	if ok, _ := checkAt(server, "R3", requested("manager", "officer-9", "officer", draftAt)...); !ok {
		t.Error("an officer sender was refused on R3")
	}
	if ok, _ := checkAt(server, "R3", requested("manager", "", "", "")...); !ok {
		t.Error("a check without sender was refused on R3")
	}
}

func waterAction(plot string, level any) string {
	return fmt.Sprintf(`{"plot_code":%q,"level_cm":%v}`, plot, level)
}

func TestRecordWaterLevelAction(t *testing.T) {
	server, store, core := seeded(t)
	ctx := context.Background()
	// no sender: 400 with the text the web shows
	rec := postJSON(server, "/agent/actions/record-water-level", actorToken, waterAction("R1", -12), requested("manager", "", "", "")...)
	mustStatus(t, rec, 400)
	contains(t, rec, "message_vi")
	// success: source message, the sender is the recorder, the acting sub the approver, one AWD_RECORDED with ids and no names
	rec = postJSON(server, "/agent/actions/record-water-level", actorToken, waterAction("R1", -12), requested("manager", "farmer-1", "farmer", draftAt)...)
	mustStatus(t, rec, 200)
	list, _ := store.Readings(ctx, "MX", "R1", 14, "2026-12-01")
	if len(list) != 1 || list[0].Source != "message" || list[0].RecordedBySub != "farmer-1" || list[0].RecordedByName != "Nguyễn Thị Hoa & Co" ||
		list[0].ApprovedBySub != "boss-1" || list[0].LevelCm != -12 || list[0].MeasuredOn != "2026-12-01" || list[0].PhotoKey != "" {
		t.Fatalf("readings = %+v", list)
	}
	if len(core.audits) != 1 || core.audits[0].Op != "AWD_RECORDED" || core.audits[0].Subject != "plot:R1" ||
		core.audits[0].Details["recorded_by_sub"] != "farmer-1" || core.audits[0].Details["approved_by_sub"] != "boss-1" || core.audits[0].Details["source"] != "message" {
		t.Fatalf("audits = %+v", core.audits)
	}
	if raw, _ := json.Marshal(core.audits[0].Details); strings.Contains(string(raw), "Hoa") {
		t.Errorf("a name went into the audit: %s", raw)
	}
	// the same day again: 409 with the message
	rec = postJSON(server, "/agent/actions/record-water-level", actorToken, waterAction("R1", 3), requested("manager", "farmer-1", "farmer", draftAt)...)
	mustStatus(t, rec, 409)
	contains(t, rec, "Thửa R1 đã có số đo ngày 01/12/2026")
	// a farmer on another household's plot: 409, nothing stored; an officer sender may write anywhere
	rec = postJSON(server, "/agent/actions/record-water-level", actorToken, waterAction("R3", 3), requested("manager", "farmer-1", "farmer", draftAt)...)
	mustStatus(t, rec, 409)
	contains(t, rec, "hộ mình")
	mustStatus(t, postJSON(server, "/agent/actions/record-water-level", actorToken, waterAction("R3", 3), requested("manager", "officer-9", "officer", draftAt)...), 200)
	// the day of the draft: outside [today - 3, today] is 409
	rec = postJSON(server, "/agent/actions/record-water-level", actorToken, waterAction("R2", 3), requested("manager", "officer-9", "officer", "2026-11-27T03:00:00Z")...)
	mustStatus(t, rec, 409)
	contains(t, rec, "Ngày đo phải từ 28/11/2026 đến 01/12/2026.")
	mustStatus(t, postJSON(server, "/agent/actions/record-water-level", actorToken, waterAction("R2", 3), requested("manager", "officer-9", "officer", "2026-11-28T03:00:00Z")...), 200)
	// payload: quoted number, out of range, outside the guardrail, unknown field, bad code
	for _, body := range []string{waterAction("R2", `"3"`), waterAction("R2", 51), waterAction("R2", 31), waterAction("R2", -41), `{"plot_code":"R2","level_cm":1,"x":1}`, waterAction("bad code", 1), `{}`, `not json`} {
		mustStatus(t, postJSON(server, "/agent/actions/record-water-level", actorToken, body, requested("manager", "officer-9", "officer", draftAt)...), 400)
	}
	// a user token and an agent token are no actor token
	mustStatus(t, postJSON(server, "/agent/actions/record-water-level", manager, waterAction("R2", 1)), 403)
	mustStatus(t, postJSON(server, "/agent/actions/record-water-level", agentToken, waterAction("R2", 1)), 403)
}

func TestRecordWaterLevelHookFailureStoresNothing(t *testing.T) {
	server, store, core := seeded(t)
	core.failAudit = errNoCore
	rec := postJSON(server, "/agent/actions/record-water-level", actorToken, waterAction("R1", -12), requested("manager", "farmer-1", "farmer", draftAt)...)
	mustStatus(t, rec, 502)
	contains(t, rec, "Lõi chưa nhận được, chưa ghi; thử lại")
	if list, _ := store.Readings(context.Background(), "MX", "", 14, "2026-12-01"); len(list) != 0 {
		t.Errorf("a reading survived: %+v", list)
	}
}

func TestSeasonWatchSuggestsTheStagesDueInTwoDays(t *testing.T) {
	server, store, _ := seededDemo(t)
	rec := doJSON(server, "GET", "/agent/season-watch", agentToken, "")
	mustStatus(t, rec, 200)
	var answer struct {
		Suggestions []suggestion `json:"suggestions"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &answer); err != nil {
		t.Fatal(err)
	}
	if len(answer.Suggestions) != 1 {
		t.Fatalf("suggestions = %+v", answer.Suggestions)
	}
	s := answer.Suggestions[0]
	if s.Action != "notify_stage_due" || s.Payload["plot_code"] != "R2" || s.Payload["stage"] != "TILLERING" || s.Labels["planned_on"] != "2026-12-02" ||
		s.Labels["planned_on_vi"] != "02/12/2026" || s.Labels["stage_vi"] == "" || s.ReasonVI == "" || len(s.Subjects) != 1 {
		t.Errorf("suggestion = %+v", s)
	}
	// a done stage and a stage three days out are not suggested; today and two days out are
	ctx := context.Background()
	done := "2026-12-01"
	if err := store.SaveStage(ctx, "MX", "DX2627", "R2", "TILLERING", nil, &done); err != nil {
		t.Fatal(err)
	}
	planned := func(plot, stage, day string) {
		if err := store.SaveStage(ctx, "MX", "DX2627", plot, stage, &day, nil); err != nil {
			t.Fatal(err)
		}
	}
	planned("R1", "TILLERING", "2026-12-04") // three days out
	planned("R3", "TILLERING", "2026-12-03") // two days out
	planned("R1", "PANICLE", "2026-12-01")   // today
	rec = doJSON(server, "GET", "/agent/season-watch", agentToken, "")
	_ = json.Unmarshal(rec.Body.Bytes(), &answer)
	got := map[string]bool{}
	for _, s := range answer.Suggestions {
		got[fmt.Sprint(s.Payload["plot_code"], "/", s.Payload["stage"])] = true
	}
	if len(got) != 2 || !got["R3/TILLERING"] || !got["R1/PANICLE"] {
		t.Errorf("suggested = %v", got)
	}
	// at most ten
	for i := 0; i < 12; i++ {
		code := fmt.Sprintf("P%02d", i)
		_ = store.SavePlot(ctx, "MX", Plot{Code: code, Name: code, Rotation: "RICE_ONLY"})
		_ = store.AddPlanting(ctx, "MX", Planting{SeasonCode: "DX2627", PlotCode: code, Variety: "ST25", DurationDays: 95, SowedOn: "2026-11-11"}, "2026-12-01", "o", "n")
		planned(code, "TILLERING", "2026-12-02")
	}
	rec = doJSON(server, "GET", "/agent/season-watch", agentToken, "")
	_ = json.Unmarshal(rec.Body.Bytes(), &answer)
	if len(answer.Suggestions) != 10 {
		t.Errorf("suggestions = %d, want 10", len(answer.Suggestions))
	}
	// only the agent's token
	mustStatus(t, doJSON(server, "GET", "/agent/season-watch", manager, ""), 403)
	mustStatus(t, doJSON(server, "GET", "/agent/season-watch", actorToken, "", requested("manager", "", "", "")...), 403)
}

func TestSeasonWatchLeavesAClosedSeasonAndAStoppedPlotAlone(t *testing.T) {
	server, store, _ := seededDemo(t)
	ctx := context.Background()
	_ = store.DeactivatePlot(ctx, "MX", "R2")
	var answer struct {
		Suggestions []suggestion `json:"suggestions"`
	}
	rec := doJSON(server, "GET", "/agent/season-watch", agentToken, "")
	_ = json.Unmarshal(rec.Body.Bytes(), &answer)
	if len(answer.Suggestions) != 0 {
		t.Errorf("a stopped plot was suggested: %+v", answer.Suggestions)
	}
}

func TestNotifyStageDueAudienceAndOrder(t *testing.T) {
	server, store, core := seededDemo(t)
	body := `{"plot_code":"R1","stage":"TILLERING"}`
	if err := store.SavePlot(context.Background(), "MX", Plot{Code: "R1", Name: "Ruộng 1", HouseholdID: "hh_mx_1", HouseholdUserID: demoFarmerSub, AreaM2: 6000, AWDEnrolled: true, Rotation: "RICE_ONLY"}); err != nil {
		t.Fatal(err)
	}
	_ = core
	spy := &notifySpy{fakeCore: core}
	server.core = spy
	rec := postJSON(server, "/agent/actions/notify-stage-due", actorToken, body, requested("manager", "", "", "")...)
	mustStatus(t, rec, 200)
	// the household first, the office second
	if len(spy.sent) != 2 || len(spy.sent[0].Users) != 1 || spy.sent[0].Users[0] != demoFarmerSub || len(spy.sent[1].Roles) != 2 {
		t.Fatalf("notices = %+v", spy.sent)
	}
	if !strings.Contains(spy.sent[0].Body, "R1") || !strings.Contains(spy.sent[0].Body, "Đẻ nhánh") {
		t.Errorf("body = %q", spy.sent[0].Body)
	}
	// a plot with no account: only the office; the household notice failing stops before the office is told, with 424
	spy.sent = nil
	mustStatus(t, postJSON(server, "/agent/actions/notify-stage-due", actorToken, `{"plot_code":"R2","stage":"TILLERING"}`, requested("manager", "", "", "")...), 200)
	if len(spy.sent) != 1 || len(spy.sent[0].Roles) != 2 {
		t.Errorf("notices for a plot without an account = %+v", spy.sent)
	}
	spy.sent, spy.failUsers = nil, true
	rec = postJSON(server, "/agent/actions/notify-stage-due", actorToken, body, requested("manager", "", "", "")...)
	mustStatus(t, rec, 424)
	if len(spy.sent) != 0 {
		t.Errorf("the office was told although the household was not: %+v", spy.sent)
	}
	// refusals
	spy.failUsers = false
	for _, c := range []struct {
		body string
		want int
	}{{`{"plot_code":"R1","stage":"SOWING"}`, 400}, {`{"plot_code":"R1","stage":"NOPE"}`, 400}, {`{"plot_code":"bad code","stage":"TILLERING"}`, 400}, {`{}`, 400},
		{`{"plot_code":"NOPE","stage":"TILLERING"}`, 404}, {`{"plot_code":"R1","stage":"HT26"}`, 400}} {
		mustStatus(t, postJSON(server, "/agent/actions/notify-stage-due", actorToken, c.body, requested("manager", "", "", "")...), c.want)
	}
	// a stage already done needs no reminder
	done := "2026-12-01"
	_ = store.SaveStage(context.Background(), "MX", "DX2627", "R1", "TILLERING", nil, &done)
	mustStatus(t, postJSON(server, "/agent/actions/notify-stage-due", actorToken, body, requested("manager", "", "", "")...), 409)
	mustStatus(t, postJSON(server, "/agent/actions/notify-stage-due", manager, body), 403)
}

type notifySpy struct {
	*fakeCore
	sent      []Notification
	failUsers bool
}

func (n *notifySpy) Notify(_ context.Context, _ Caller, note Notification) error {
	if n.failUsers && len(note.Users) > 0 {
		return errNoCore
	}
	n.sent = append(n.sent, note)
	return nil
}

// A stage is suggested until its reminder was sent: self-operation must not send the same reminder three days in a row.
func TestSeasonWatchSuggestsAStageOnlyUntilItsReminderWasSent(t *testing.T) {
	server, store, _ := seededDemo(t)
	watch := func() []suggestion {
		var answer struct {
			Suggestions []suggestion `json:"suggestions"`
		}
		_ = json.Unmarshal(doJSON(server, "GET", "/agent/season-watch", agentToken, "").Body.Bytes(), &answer)
		return answer.Suggestions
	}
	if len(watch()) != 1 {
		t.Fatalf("suggestions = %+v", watch())
	}
	body := `{"plot_code":"R2","stage":"TILLERING"}`
	mustStatus(t, postJSON(server, "/agent/actions/notify-stage-due", actorToken, body, requested("manager", "", "", "")...), 200)
	if got := watch(); len(got) != 0 {
		t.Errorf("a reminded stage was suggested again: %+v", got)
	}
	// the next day it is still not suggested
	server.cfg.Now = func() time.Time { return testNow.Add(24 * time.Hour) }
	if got := watch(); len(got) != 0 {
		t.Errorf("a reminded stage was suggested the next day: %+v", got)
	}
	server.cfg.Now = func() time.Time { return testNow }
	// a failed notification does not count as sent
	core := &fakeCore{}
	spy := &notifySpy{fakeCore: core, failUsers: true}
	server.core = spy
	_ = store.SavePlot(context.Background(), "MX", Plot{Code: "R2", Name: "Ruộng sau kênh", HouseholdID: "hh_mx_2", HouseholdUserID: "u-r2", AWDEnrolled: true, Rotation: "RICE_ONLY"})
	moved := "2026-12-03" // moving the planned day asks for a new reminder
	if err := store.SaveStage(context.Background(), "MX", "DX2627", "R2", "TILLERING", &moved, nil); err != nil {
		t.Fatal(err)
	}
	if got := watch(); len(got) != 1 {
		t.Fatalf("a moved stage was not suggested again: %+v", got)
	}
	mustStatus(t, postJSON(server, "/agent/actions/notify-stage-due", actorToken, body, requested("manager", "", "", "")...), 424)
	if got := watch(); len(got) != 1 {
		t.Errorf("a failed reminder was counted as sent: %+v", got)
	}
}
