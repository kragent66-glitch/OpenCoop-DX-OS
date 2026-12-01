// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"
)

var actorToken = "Bearer " + jwt(map[string]any{"sub": "svc", "azp": "dxos-apps-actor"})
var agentToken = "Bearer " + jwt(map[string]any{"sub": "ag", "htx_code": "LN", "azp": "dxos-agent-LN", "realm_access": map[string]any{"roles": []string{"agent"}}})

// seededDemo is the demo data of the cooperative LN at the test clock (2026-12-01): B2 in its period until 12 December, B4 until tomorrow.
func seededDemo(t *testing.T) (*Server, *fakeStore, *fakeCore) {
	t.Helper()
	server, store, core := newTestServer(t)
	if _, err := store.Seed(context.Background(), "LN", "2026-12-01"); err != nil {
		t.Fatal(err)
	}
	return server, store, core
}

// requested gives the headers of an actor call: the approver and, when sub is set, the sender of the draft.
func requested(approverRole, sub, role, at string) []string {
	h := []string{"X-Dxos-Acting-Sub", "boss-1", "X-Dxos-Acting-Role", approverRole, "X-Dxos-Acting-Htx", "LN"}
	if sub != "" {
		h = append(h, "X-Dxos-Requested-By-Sub", sub, "X-Dxos-Requested-By-Name", url.PathEscape("Nguyễn Thị Hoa & Co"), "X-Dxos-Requested-By-Role", role, "X-Dxos-Requested-At", at)
	}
	return h
}

func postJSON(server *Server, path, token, body string, extra ...string) *httptest.ResponseRecorder {
	return doJSON(server, "POST", path, token, body, extra...)
}

func checkAt(server *Server, block string, extra ...string) (bool, string) {
	rec := doJSON(server, "GET", "/agent/checks/phi_clear?block_code="+url.QueryEscape(block), actorToken, "", extra...)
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

func TestPhiClearCheck(t *testing.T) {
	server, _, _ := seededDemo(t)
	if ok, reason := checkAt(server, "B2", requested("manager", "", "", "")...); ok || !contains2(reason, "12/12/2026") || !contains2(reason, "Azoxystrobin") {
		t.Errorf("B2 = %v %q", ok, reason)
	}
	if ok, reason := checkAt(server, "B1", requested("manager", "", "", "")...); !ok || reason != "" {
		t.Errorf("B1 = %v %q", ok, reason)
	}
	for block, want := range map[string]bool{"NOPE": false, "bad code!": false, "": false} {
		if ok, reason := checkAt(server, block, requested("officer", "", "", "")...); ok != want || reason == "" {
			t.Errorf("%q = %v %q", block, ok, reason)
		}
	}
	// the check is for the starters and the accountant: a farmer's draft is checked with the acting role of the sender
	if ok, _ := checkAt(server, "B1", requested("farmer", "", "", "")...); !ok {
		t.Error("a farmer as acting role was refused on a check")
	}
	if ok, _ := checkAt(server, "B1", requested("accountant", "", "", "")...); !ok {
		t.Error("an accountant as acting role was refused on a check")
	}
	rec := doJSON(server, "GET", "/agent/checks/phi_clear?block_code=B1", manager, "")
	mustStatus(t, rec, 403) // a user token is no actor token
}

// The day of the check is the Vietnam day of Requested-At when the four headers are valid, else today.
func TestPhiClearCheckUsesTheDayOfTheDraft(t *testing.T) {
	server, _, _ := seededDemo(t)
	// B4 clears on 2 December: blocked today (1 December), clear for a draft written at 17:30 UTC on 1 December (already 2 December in Vietnam).
	if ok, _ := checkAt(server, "B4", requested("manager", "", "", "")...); ok {
		t.Error("B4 clear today")
	}
	// The server clock at 17:35 UTC is already 2 December in Vietnam: the draft of 17:30 UTC is judged on 2 December, today is 2 December too.
	server.cfg.Now = func() time.Time { return time.Date(2026, 12, 1, 17, 35, 0, 0, time.UTC) }
	if ok, _ := checkAt(server, "B4", requested("manager", "farmer-x", "officer", "2026-12-01T17:30:00Z")...); !ok {
		t.Error("B4 must be clear on the Vietnam day 2 December")
	}
	if ok, _ := checkAt(server, "B4", requested("manager", "", "", "")...); !ok {
		t.Error("without a draft the check must use the Vietnam day 2 December too")
	}
	server.cfg.Now = func() time.Time { return testNow }
	// B3 cleared on 28 November: clear on that day and after.
	if ok, _ := checkAt(server, "B3", requested("manager", "", "", "")...); !ok {
		t.Error("B3 blocked today")
	}
	if ok, _ := checkAt(server, "B3", requested("manager", "farmer-x", "officer", "2026-11-28T03:00:00Z")...); !ok {
		t.Error("B3 must be clear on its phi_until day")
	}
	// headers that are not all valid fall back to today
	broken := requested("manager", "farmer-x", "officer", "yesterday")
	if ok, _ := checkAt(server, "B3", broken...); !ok {
		t.Error("broken Requested-At did not fall back to today")
	}
}

// I-1: for a farmer sender the check applies the same ownership rule as the action, so the draft fails before the approver presses approve.
func TestPhiClearCheckAppliesTheFarmerScope(t *testing.T) {
	server, _, _ := seededDemo(t)
	farmerDraft := func(block, sub string) (bool, string) {
		return checkAt(server, block, requested("manager", sub, "farmer", draftAt)...)
	}
	if ok, reason := farmerDraft("B1", demoFarmerSub); !ok || reason != "" { // the sender's own block
		t.Errorf("own block = %v %q", ok, reason)
	}
	if ok, reason := farmerDraft("B3", demoFarmerSub); ok || !contains2(reason, "hộ mình") { // another household's block
		t.Errorf("another household's block = %v %q", ok, reason)
	}
	if ok, reason := farmerDraft("B4", demoFarmerSub); ok || reason == "" { // a block whose household has no account
		t.Errorf("block without an account = %v %q", ok, reason)
	}
	if ok, _ := farmerDraft("B1", "farmer-other"); ok { // the same block, another farmer
		t.Error("another farmer passed on B1")
	}
	// the office sender and a check without sender are not held to the ownership rule
	if ok, _ := checkAt(server, "B3", requested("manager", "officer-9", "officer", draftAt)...); !ok {
		t.Error("an officer sender was refused on B3")
	}
	if ok, _ := checkAt(server, "B3", requested("manager", "", "", "")...); !ok {
		t.Error("a check without sender was refused on B3")
	}
	// the block in its period still says so for the owner
	if ok, reason := farmerDraft("B2", demoFarmerSub); ok || !contains2(reason, "cách ly") {
		t.Errorf("B2 = %v %q", ok, reason)
	}
}

// M-2: a draft dated outside [today - 3, today] is refused by the check with the sentence of the action.
func TestPhiClearCheckAppliesTheDateWindow(t *testing.T) {
	server, _, _ := seededDemo(t)
	for _, at := range []string{"2026-11-27T03:00:00Z", "2026-11-20T03:00:00Z", "2026-12-02T03:00:00Z", "2026-12-04T03:00:00Z"} {
		ok, reason := checkAt(server, "B1", requested("manager", "officer-9", "officer", at)...)
		if ok || !contains2(reason, "28/11/2026 đến 01/12/2026") {
			t.Errorf("Requested-At %s = %v %q", at, ok, reason)
		}
	}
	if ok, _ := checkAt(server, "B1", requested("manager", "officer-9", "officer", "2026-11-28T03:00:00Z")...); !ok {
		t.Error("today - 3 was refused")
	}
}

func TestPhiClearCheckRefusesAStoppedBlock(t *testing.T) {
	server, store, _ := seededDemo(t)
	_ = store.DeactivateBlock(context.Background(), "LN", "B1")
	if ok, reason := checkAt(server, "B1", requested("manager", "", "", "")...); ok || !contains2(reason, "ngừng") {
		t.Errorf("stopped block = %v %q", ok, reason)
	}
}

const draftAt = "2026-12-01T03:00:00Z"

func TestRecordHarvestLotAction(t *testing.T) {
	server, store, core := seededDemo(t)
	ctx := context.Background()
	call := func(body string, extra ...string) *httptest.ResponseRecorder {
		return postJSON(server, "/agent/actions/record-harvest-lot", actorToken, body, extra...)
	}
	// no sender of the draft: refused, with a Vietnamese message
	rec := call(`{"block_code":"B1","quantity_kg":100}`, requested("manager", "", "", "")...)
	mustStatus(t, rec, 400)
	contains(t, rec, "message_vi")
	// a farmer sender on the block of another household: 409
	rec = call(`{"block_code":"B3","quantity_kg":100}`, requested("manager", demoFarmerSub, "farmer", draftAt)...)
	mustStatus(t, rec, 409)
	// a block in its PHI period: 409 with the text, nothing stored
	rec = call(`{"block_code":"B2","quantity_kg":100}`, requested("manager", demoFarmerSub, "farmer", draftAt)...)
	mustStatus(t, rec, 409)
	contains(t, rec, "còn trong thời gian cách ly đến 12/12/2026")
	if lots, _ := store.Lots(ctx, "LN", 10); len(lots) != 2 {
		t.Fatalf("a lot was stored by a refused call: %d lots", len(lots))
	}
	// bounds and shape
	mustStatus(t, call(`{"block_code":"B1","quantity_kg":10001}`, requested("manager", demoFarmerSub, "farmer", draftAt)...), 400)
	mustStatus(t, call(`{"block_code":"B1","quantity_kg":"100"}`, requested("manager", demoFarmerSub, "farmer", draftAt)...), 400)
	mustStatus(t, call(`{"block_code":"B1","quantity_kg":100,"x":1}`, requested("manager", demoFarmerSub, "farmer", draftAt)...), 400)
	// a draft too old for the window: 409
	mustStatus(t, call(`{"block_code":"B1","quantity_kg":100}`, requested("manager", demoFarmerSub, "farmer", "2026-11-20T03:00:00Z")...), 409)
	// success: the lot belongs to the sender, approved by the approver
	core.audits = nil
	rec = call(`{"block_code":"B1","quantity_kg":250}`, requested("manager", demoFarmerSub, "farmer", draftAt)...)
	mustStatus(t, rec, 200)
	lots, _ := store.Lots(ctx, "LN", 10)
	var got HarvestLot
	for _, l := range lots {
		if l.Source == "message" {
			got = l
		}
	}
	if got.Code != "B1-261201-1" || got.RecordedBySub != demoFarmerSub || got.RecordedByName != "Nguyễn Thị Hoa & Co" || got.ApprovedBySub != "boss-1" || got.QuantityKg != 250 || got.HarvestedOn != "2026-12-01" {
		t.Errorf("lot = %+v", got)
	}
	if ops := core.ops(); len(ops) != 1 || ops[0] != "HARVEST_LOT_RECORDED lot:B1-261201-1" || core.audits[0].Details["source"] != "message" ||
		core.audits[0].Details["recorded_by_sub"] != demoFarmerSub || core.audits[0].Details["approved_by_sub"] != "boss-1" {
		t.Errorf("audits = %v", ops)
	}
	// an officer sender writes on any block; the day is the Vietnam day of the draft
	rec = call(`{"block_code":"B3","quantity_kg":40}`, requested("officer", "officer-9", "officer", "2026-11-30T17:30:00Z")...)
	mustStatus(t, rec, 200)
	contains(t, rec, "2026-12-01")
}

func TestRecordHarvestLotActionHookFailureIs502AndStoresNothing(t *testing.T) {
	server, store, core := seededDemo(t)
	core.failAudit = errNoCore
	rec := postJSON(server, "/agent/actions/record-harvest-lot", actorToken, `{"block_code":"B1","quantity_kg":100}`, requested("manager", demoFarmerSub, "farmer", draftAt)...)
	mustStatus(t, rec, 502)
	contains(t, rec, "Lõi chưa nhận được, chưa ghi; thử lại")
	if lots, _ := store.Lots(context.Background(), "LN", 10); len(lots) != 2 {
		t.Errorf("%d lots, want the 2 seeded", len(lots))
	}
}

func TestActionRoutesRefuseUserAndAgentTokens(t *testing.T) {
	server, _, _ := seededDemo(t)
	for _, token := range []string{manager, farmer1, agentToken} {
		mustStatus(t, postJSON(server, "/agent/actions/record-harvest-lot", token, `{"block_code":"B1","quantity_kg":5}`), 403)
		mustStatus(t, postJSON(server, "/agent/actions/notify-phi-ending", token, `{"block_code":"B4"}`), 403)
	}
	mustStatus(t, postJSON(server, "/agent/actions/record-harvest-lot", "", `{}`), 401)
}

func TestPhiWatchSuggestsOnlyTheBlockThatClearsTomorrow(t *testing.T) {
	server, _, _ := seededDemo(t)
	rec := doJSON(server, "GET", "/agent/phi-watch", agentToken, "")
	mustStatus(t, rec, 200)
	var body struct {
		Suggestions []struct {
			Action   string            `json:"action"`
			Payload  map[string]any    `json:"payload"`
			Labels   map[string]string `json:"labels"`
			ReasonVI string            `json:"reason_vi"`
			Subjects []string          `json:"subjects"`
		} `json:"suggestions"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || len(body.Suggestions) != 1 {
		t.Fatalf("body = %s, %v", rec.Body.String(), err)
	}
	s := body.Suggestions[0]
	if s.Action != "notify_phi_ending" || s.Payload["block_code"] != "B4" || s.Labels["phi_until"] != "2026-12-02" || s.Labels["phi_until_vi"] != "02/12/2026" || s.ReasonVI == "" || len(s.Subjects) != 1 || s.Subjects[0] != "B4" {
		t.Errorf("suggestion = %+v", s)
	}
	mustStatus(t, doJSON(server, "GET", "/agent/phi-watch", manager, ""), 403)
	mustStatus(t, doJSON(server, "GET", "/agent/phi-watch", actorToken, "", requested("manager", "", "", "")...), 403)
}

func TestPhiWatchSkipsABlockWithTomorrowsLotAndCapsAtTen(t *testing.T) {
	server, store, _ := seededDemo(t)
	ctx := context.Background()
	product, _ := store.SaveProduct(ctx, "LN", Product{Name: "Thuốc Z", ActiveIngredient: "z", PhiDays: 7}, nil)
	for i := 0; i < 12; i++ {
		code := fmt.Sprintf("W%02d", i)
		_ = store.SaveBlock(ctx, "LN", Block{Code: code, Name: code})
		// sprayed 6 days ago with 7 days of interval: clears tomorrow
		if _, err := store.RecordSpray(ctx, "LN", SprayInput{BlockCode: code, SprayedOn: "2026-11-25", ProductID: product.ID, DoseAmount: 1, DoseUnit: "G_PER_16L", Tanks: 1}, "2026-12-01", nil); err != nil {
			t.Fatal(err)
		}
	}
	count := func() int {
		rec := doJSON(server, "GET", "/agent/phi-watch", agentToken, "")
		var body struct {
			Suggestions []struct {
				Payload map[string]any `json:"payload"`
			} `json:"suggestions"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &body)
		return len(body.Suggestions)
	}
	if n := count(); n != 10 {
		t.Errorf("%d suggestions, want the cap of 10", n)
	}
	// a block that already has a lot dated tomorrow is left out (the lot is written straight into the fake: the form cannot date ahead)
	store.lots["LN"] = append(store.lots["LN"], HarvestLot{Code: "B4-261202-1", BlockCode: "B4", HarvestedOn: "2026-12-02", QuantityKg: 5})
	for i := 0; i < 12; i++ {
		store.lots["LN"] = append(store.lots["LN"], HarvestLot{Code: fmt.Sprintf("W%02d-261202-1", i), BlockCode: fmt.Sprintf("W%02d", i), HarvestedOn: "2026-12-02", QuantityKg: 5})
	}
	if n := count(); n != 0 {
		t.Errorf("%d suggestions after every block got tomorrow's lot, want 0", n)
	}
}

func TestNotifyPhiEndingAction(t *testing.T) {
	server, store, core := seededDemo(t)
	call := func(body string) *httptest.ResponseRecorder {
		return postJSON(server, "/agent/actions/notify-phi-ending", actorToken, body, requested("manager", "", "", "")...)
	}
	mustStatus(t, call(`{"block_code":"B1"}`), 409) // not in a period any more: nothing to remind
	rec := call(`{"block_code":"B4"}`)
	mustStatus(t, rec, 200)
	// B4 belongs to household 3, which has no account: the office only
	if len(core.notified) != 1 || len(core.notified[0].Roles) != 2 || core.notified[0].Link != "" {
		t.Fatalf("notified = %+v", core.notified)
	}
	// a block of a household with an account: the account is told too
	_ = store.SaveBlock(context.Background(), "LN", Block{Code: "B4", Name: "Vườn 4", HouseholdID: "hh1", HouseholdUserID: "farmer-1"})
	core.notified = nil
	mustStatus(t, call(`{"block_code":"B4"}`), 200)
	// M-1: the household first (it is the only party the reminder informs), the office second
	if len(core.notified) != 2 || len(core.notified[0].Users) != 1 || core.notified[0].Users[0] != "farmer-1" || !contains2(core.notified[0].Body, "02/12/2026") ||
		len(core.notified[1].Roles) != 2 {
		t.Fatalf("notified = %+v", core.notified)
	}
	// a household that cannot be told leaves the office untold and the proposal failed
	core.notified, core.failNotifyUsers = nil, true
	mustStatus(t, call(`{"block_code":"B4"}`), 424)
	if len(core.notified) != 0 {
		t.Errorf("the office was told after the household failed: %+v", core.notified)
	}
	core.failNotifyUsers = false
	mustStatus(t, call(`{"block_code":"NOPE"}`), 404)
	mustStatus(t, call(`{"block_code":""}`), 400)
	mustStatus(t, call(`{}`), 400)
	_ = store.DeactivateBlock(context.Background(), "LN", "B4")
	mustStatus(t, call(`{"block_code":"B4"}`), 404)
}

var _ = http.StatusOK
