// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"strings"
	"testing"
)

// reminderFixture: A1 stocked 20 days before testNow (30 Nov), A2 stocked 60 days before, B1 stocked 30 days before;
// A2 also has a harvest on 5 Dec while its withdrawal runs to 7 Dec.
func reminderFixture(t *testing.T) (*Server, *fakeStore, *fakeCore) {
	t.Helper()
	server, store, core := healthFixture(t)
	ctx := context.Background()
	_ = store.SaveHatchery(ctx, "ST", Hatchery{Code: "H1", Name: "Trại", Approved: true})
	cert, _ := store.AddCert(ctx, "ST", QuarantineCert{HatcheryCode: "H1", CertNo: "KD1", FileKey: "k"})
	for pond, d := range map[string]int{"A1": 20, "A2": 60, "B1": 30} {
		_, _ = store.CreateSeedBatch(ctx, "ST", SeedBatch{PondCode: pond, HatcheryCode: "H1", CertID: cert, StockedOn: day(2026, 11, 30).AddDate(0, 0, -d), PostCount: 1000})
	}
	_, _ = store.CreateSchedule(ctx, "ST", HarvestSchedule{PondCode: "A2", PlannedOn: day(2026, 12, 5), ExpectedG: 1000, ExpectedSize: 50})
	until := day(2026, 12, 7)
	p := store.ponds["ST"]["A2"]
	p.WithdrawalUntil = &until
	store.ponds["ST"]["A2"] = p
	core.latest = map[string]Latest{}
	return server, store, core
}

func TestPondWatchSuggestsTheMilestonesOnTheirFirstDayAndAHarvestInsideTheWithdrawal(t *testing.T) {
	server, _, _ := reminderFixture(t)
	rec := do(server, "GET", "/agent/pond-watch", agentST, nil)
	mustStatus(t, rec, 200)
	var answer struct{ Suggestions []suggestion }
	decodeJSON(t, rec, &answer)
	got := map[string]string{}
	for _, s := range answer.Suggestions {
		if s.Action == reminderAction {
			got[s.Payload["pond_code"].(string)+"/"+s.Payload["reminder"].(string)] = s.Subjects[0]
		}
	}
	for _, want := range []string{"A1/MILESTONE_20", "A2/MILESTONE_60", "A2/WITHDRAWAL_HARVEST"} {
		if got[want] == "" {
			t.Errorf("missing %s; got %v", want, got)
		}
	}
	if len(got) != 3 {
		t.Errorf("B1 (day 30) or another pond got a reminder: %v", got)
	}
	// The subject of a milestone names the batch, so a new stocking gets its own reminders.
	if !strings.Contains(got["A1/MILESTONE_20"], ":MILESTONE_20") {
		t.Errorf("subject = %q", got["A1/MILESTONE_20"])
	}
}

func TestTheReminderActionChecksAgainAndTellsTheHousehold(t *testing.T) {
	server, store, core := reminderFixture(t)
	rec := doBody(server, "POST", "/agent/actions/notify-pond-reminder", actorToken, "application/json", `{"pond_code":"A2","reminder":"WITHDRAWAL_HARVEST"}`,
		"X-Dxos-Acting-Sub", "u9", "X-Dxos-Acting-Role", "manager", "X-Dxos-Acting-Htx", "ST")
	mustStatus(t, rec, 200)
	if len(core.notified) != 2 || core.notified[0].n.Roles == nil || strings.Join(core.notified[1].n.Users, ",") != "kc2" {
		t.Fatalf("notices = %+v", core.notified)
	}
	if !strings.Contains(core.notified[0].n.Body, "05/12/2026") || !strings.Contains(core.notified[0].n.Body, "07/12/2026") {
		t.Errorf("body = %q", core.notified[0].n.Body)
	}
	// The drug line was corrected meanwhile: nothing left to remind.
	p := store.ponds["ST"]["A2"]
	p.WithdrawalUntil = nil
	store.ponds["ST"]["A2"] = p
	rec = doBody(server, "POST", "/agent/actions/notify-pond-reminder", actorToken, "application/json", `{"pond_code":"A2","reminder":"WITHDRAWAL_HARVEST"}`,
		"X-Dxos-Acting-Sub", "u9", "X-Dxos-Acting-Role", "manager", "X-Dxos-Acting-Htx", "ST")
	mustStatus(t, rec, 409)
	rec = doBody(server, "POST", "/agent/actions/notify-pond-reminder", actorToken, "application/json", `{"pond_code":"A1","reminder":"MILESTONE_20"}`,
		"X-Dxos-Acting-Sub", "u9", "X-Dxos-Acting-Role", "officer", "X-Dxos-Acting-Htx", "ST")
	mustStatus(t, rec, 200)
	if !strings.Contains(core.notified[2].n.Body, "10/11/2026") {
		t.Errorf("milestone body = %q", core.notified[2].n.Body)
	}
}

func TestTheReminderActionRefusesBadBodiesAndPeople(t *testing.T) {
	server, _, _ := reminderFixture(t)
	for _, body := range []string{`{"pond_code":"A1","reminder":"SOMETHING"}`, `{"pond_code":"A1"}`, `{"pond_code":"A1","reminder":"MILESTONE_20","x":1}`, `{"pond_code":"a/b","reminder":"MILESTONE_20"}`} {
		rec := doBody(server, "POST", "/agent/actions/notify-pond-reminder", actorToken, "application/json", body,
			"X-Dxos-Acting-Sub", "u9", "X-Dxos-Acting-Role", "manager", "X-Dxos-Acting-Htx", "ST")
		mustStatus(t, rec, 400)
	}
	// A person's token cannot call an action directly.
	mustStatus(t, doBody(server, "POST", "/agent/actions/notify-pond-reminder", managerST, "application/json", `{"pond_code":"A1","reminder":"MILESTONE_20"}`), 403)
}

func TestPondWatchStillAnswersWhenTheRemindersFail(t *testing.T) {
	server, store, _ := reminderFixture(t)
	store.failOn = "ListSeedBatches"
	rec := do(server, "GET", "/agent/pond-watch", agentST, nil)
	mustStatus(t, rec, 200) // the oxygen part is not lost
}
