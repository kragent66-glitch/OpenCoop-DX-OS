// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/url"
	"strings"
	"testing"
)

func TestSeasonFormsAndTheWindowRule(t *testing.T) {
	server, store, _ := seeded(t)
	ctx := context.Background()
	mustStatus(t, do(server, "POST", "/seasons", officer, url.Values{"code": {"HT27"}, "name": {"Hè Thu 2027"}, "sow_from": {"2027-05-01"}, "sow_to": {"2027-06-15"}}), 303)
	if _, _, _, found, _ := store.Season(ctx, "MX", "HT27"); !found {
		t.Error("the season was not saved")
	}
	for _, form := range []url.Values{
		{"code": {"ht27"}, "name": {"x"}, "sow_from": {"2027-05-01"}, "sow_to": {"2027-06-15"}}, // lower case code
		{"code": {"HT28"}, "name": {"x"}, "sow_from": {"2027-06-15"}, "sow_to": {"2027-05-01"}}, // reversed
		{"code": {"HT28"}, "name": {"x"}, "sow_from": {"0000-01-01"}, "sow_to": {"2027-05-01"}}, // before 2000
	} {
		mustStatus(t, do(server, "POST", "/seasons", officer, form), 400)
	}
	// the window of a season with a planting cannot move; its name can
	mustStatus(t, do(server, "POST", "/seasons", officer, url.Values{"code": {"DX2627"}, "name": {"Đổi tên"}, "sow_from": {"2026-10-01"}, "sow_to": {"2026-12-15"}}), 400)
	mustStatus(t, do(server, "POST", "/seasons", officer, url.Values{"code": {"DX2627"}, "name": {"Đổi tên"}, "sow_from": {"2026-11-01"}, "sow_to": {"2026-12-15"}}), 303)
	contains(t, do(server, "GET", "/seasons", officer, nil), "Đổi tên", "HT27", "Đang mở")
}

func TestAPlantingMakesSixStagesAndFlagsASowingOutsideTheWindow(t *testing.T) {
	server, store, _ := seeded(t)
	ctx := context.Background()
	planting := func(plot, sowed string) url.Values {
		return url.Values{"plot_code": {plot}, "variety": {"ST25"}, "duration_days": {"95"}, "sowed_on": {sowed}, "shrimp_season_code": {"TOM-2627"}}
	}
	// inside the window: redirect, six stages with the dates of the calendar rule
	mustStatus(t, do(server, "POST", "/seasons/DX2627/plantings", officer, planting("R2", "2026-12-01")), 303)
	_, plantings, stages, _, _ := store.Season(ctx, "MX", "DX2627")
	if len(plantings) != 2 || len(stages) != 12 {
		t.Fatalf("plantings %d, stages %d", len(plantings), len(stages))
	}
	want := stageDates("2026-12-01", 95)
	got := map[string]string{}
	for _, s := range stages {
		if s.PlotCode == "R2" {
			got[s.Stage] = s.PlannedOn
		}
	}
	for _, w := range want {
		if got[w.Stage] != w.PlannedOn {
			t.Errorf("stage %s = %q, want %q", w.Stage, got[w.Stage], w.PlannedOn)
		}
	}
	if got["SOWING"] != "2026-12-01" || got["HARVEST"] != "2027-03-06" || got["TILLERING"] != "2026-12-21" {
		t.Errorf("stages of R2 = %v", got)
	}
	// outside the window: stored, and the page says so (200 with a notice, not a refusal)
	rec := do(server, "POST", "/seasons/DX2627/plantings", officer, planting("R3", "2026-12-20"))
	mustStatus(t, rec, 200)
	contains(t, rec, "ngoài khung xuống giống")
	if _, plantings, stages, _, _ = store.Season(ctx, "MX", "DX2627"); len(plantings) != 3 || len(stages) != 18 {
		t.Errorf("the late sowing was not stored: %d plantings, %d stages", len(plantings), len(stages))
	}
	contains(t, do(server, "GET", "/seasons/DX2627", officer, nil), "ngoài khung")
	// refusals: duration out of range, same plot twice, unknown plot, bad day
	for _, bad := range []url.Values{
		{"plot_code": {"R2"}, "variety": {"ST25"}, "duration_days": {"95"}, "sowed_on": {"2026-12-01"}},
		{"plot_code": {"R2"}, "variety": {"ST25"}, "duration_days": {"79"}, "sowed_on": {"2026-12-01"}},
		{"plot_code": {"R2"}, "variety": {"ST25"}, "duration_days": {"151"}, "sowed_on": {"2026-12-01"}},
		{"plot_code": {"NOPE"}, "variety": {"ST25"}, "duration_days": {"95"}, "sowed_on": {"2026-12-01"}},
		{"plot_code": {"R2"}, "variety": {"ST25"}, "duration_days": {"x"}, "sowed_on": {"2026-12-01"}},
	} {
		mustStatus(t, do(server, "POST", "/seasons/DX2627/plantings", officer, bad), 400)
	}
	mustStatus(t, do(server, "POST", "/seasons/NOPE/plantings", officer, planting("R2", "2026-12-01")), 404)
}

func TestStagesCanBeMovedAndMarkedDoneAndASeasonCloses(t *testing.T) {
	server, store, _ := seeded(t)
	ctx := context.Background()
	stage := url.Values{"plot_code": {"R1"}, "stage": {"TILLERING"}, "planned_on": {"2026-12-12"}, "done_on": {"2026-12-01"}}
	mustStatus(t, do(server, "POST", "/seasons/DX2627/stages", officer, stage), 303)
	_, _, stages, _, _ := store.Season(ctx, "MX", "DX2627")
	for _, s := range stages {
		if s.Stage == "TILLERING" && (s.PlannedOn != "2026-12-12" || s.DoneOn != "2026-12-01") {
			t.Errorf("stage = %+v", s)
		}
	}
	// clearing the done day (an empty field) keeps the planned day
	mustStatus(t, do(server, "POST", "/seasons/DX2627/stages", officer, url.Values{"plot_code": {"R1"}, "stage": {"TILLERING"}, "planned_on": {"2026-12-12"}, "done_on": {""}}), 303)
	_, _, stages, _, _ = store.Season(ctx, "MX", "DX2627")
	for _, s := range stages {
		if s.Stage == "TILLERING" && (s.PlannedOn != "2026-12-12" || s.DoneOn != "") {
			t.Errorf("stage after clearing = %+v", s)
		}
	}
	// a done day in the future is a typing mistake; a stage that does not exist is refused
	mustStatus(t, do(server, "POST", "/seasons/DX2627/stages", officer, url.Values{"plot_code": {"R1"}, "stage": {"TILLERING"}, "planned_on": {"2026-12-12"}, "done_on": {"2026-12-02"}}), 400)
	mustStatus(t, do(server, "POST", "/seasons/DX2627/stages", officer, url.Values{"plot_code": {"R1"}, "stage": {"NOPE"}, "planned_on": {"2026-12-12"}}), 400)
	// closing: 303, then the season takes no more plantings, inputs or lots
	mustStatus(t, do(server, "POST", "/seasons/DX2627/close", manager, url.Values{}), 303)
	contains(t, do(server, "GET", "/seasons/DX2627", manager, nil), "Đã đóng")
	mustStatus(t, do(server, "POST", "/seasons/DX2627/plantings", officer, url.Values{"plot_code": {"R2"}, "variety": {"ST25"}, "duration_days": {"95"}, "sowed_on": {"2026-12-01"}}), 409)
	mustStatus(t, do(server, "POST", "/seasons/NOPE/close", manager, url.Values{}), 404)
}

// The done day is checked as a date before it is compared with today.
func TestStageDoneDayIsValidatedBeforeItIsCompared(t *testing.T) {
	server, _, _ := seeded(t)
	form := url.Values{"plot_code": {"R1"}, "stage": {"TILLERING"}, "planned_on": {"2026-12-12"}, "done_on": {"abc"}}
	rec := do(server, "POST", "/seasons/DX2627/stages", officer, form)
	mustStatus(t, rec, 400)
	contains(t, rec, "Ngày làm không hợp lệ")
	if strings.Contains(rec.Body.String(), "tương lai") {
		t.Error("a malformed day was called a future day")
	}
	form.Set("done_on", "9999-01-01")
	contains(t, do(server, "POST", "/seasons/DX2627/stages", officer, form), "tương lai")
}

// The sowing that is recorded is done: on the sowing day or earlier its stage is marked, so the season page does not call it overdue.
func TestPlantingMarksTheSowingStageDoneUnlessItIsInTheFuture(t *testing.T) {
	server, store, _ := seeded(t)
	ctx := context.Background()
	planting := func(plot, sowed string) url.Values {
		return url.Values{"plot_code": {plot}, "variety": {"ST25"}, "duration_days": {"95"}, "sowed_on": {sowed}}
	}
	mustStatus(t, do(server, "POST", "/seasons/DX2627/plantings", officer, planting("R2", "2026-12-01")), 303) // today
	mustStatus(t, do(server, "POST", "/seasons/DX2627/plantings", officer, planting("R3", "2026-12-03")), 303) // two days ahead
	_, _, stages, _, _ := store.Season(ctx, "MX", "DX2627")
	done := map[string]string{}
	for _, s := range stages {
		if s.Stage == "SOWING" {
			done[s.PlotCode] = s.DoneOn
		} else if s.DoneOn != "" && s.PlotCode != "R1" {
			t.Errorf("a stage other than the sowing is done: %+v", s)
		}
	}
	if done["R1"] != "2026-11-21" || done["R2"] != "2026-12-01" || done["R3"] != "" {
		t.Errorf("sowing done days = %v", done)
	}
	// and the page shows no overdue sowing for them
	if body := do(server, "GET", "/seasons/DX2627", officer, nil).Body.String(); strings.Contains(body, "quá hạn") {
		t.Error("the season page calls a recorded sowing overdue")
	}
}

// The dashboard card counts the stages of the next seven days (today to today + 6), not the sowing, and not a stage already done.
func TestStagesCardSpansSevenDaysAndSkipsTheSowing(t *testing.T) {
	_, store, _ := seeded(t)
	ctx := context.Background()
	today := "2026-12-01"
	if err := store.AddPlanting(ctx, "MX", Planting{SeasonCode: "DX2627", PlotCode: "R2", Variety: "ST25", DurationDays: 95, SowedOn: today}, today, "o1", "n"); err != nil {
		t.Fatal(err)
	}
	if err := store.AddPlanting(ctx, "MX", Planting{SeasonCode: "DX2627", PlotCode: "R3", Variety: "ST25", DurationDays: 95, SowedOn: addDays(today, 3)}, today, "o1", "n"); err != nil {
		t.Fatal(err) // its sowing is planned in three days and not done: still not a due stage (the worker leaves the sowing out too)
	}
	move := func(plot, stage, day string) {
		if err := store.SaveStage(ctx, "MX", "DX2627", plot, stage, &day, nil); err != nil {
			t.Fatal(err)
		}
	}
	move("R1", "TILLERING", addDays(today, 6))  // counted
	move("R1", "PANICLE", addDays(today, 7))    // the eighth day: not counted
	move("R1", "FLOWERING", addDays(today, -1)) // past: not counted
	move("R2", "TILLERING", today)              // counted
	move("R2", "PANICLE", addDays(today, 3))    // done: not counted
	done := "2026-12-01"
	if err := store.SaveStage(ctx, "MX", "DX2627", "R2", "PANICLE", nil, &done); err != nil {
		t.Fatal(err)
	}
	o, err := store.Overview(ctx, "MX", today)
	if err != nil || o.StagesDue != 2 {
		t.Errorf("stages due = %+v, %v (R2 sowing is done today and is not a due stage either way)", o, err)
	}
}
