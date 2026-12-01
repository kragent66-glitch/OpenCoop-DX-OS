// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"testing"
)

func TestSeedCountsAndShape(t *testing.T) {
	store, ctx, today := newFakeStore(), context.Background(), "2026-12-01"
	counts, err := store.Seed(ctx, "MX", today)
	if err != nil {
		t.Fatal(err)
	}
	if line := counts.Line("MX"); line != "seed-demo MX: plots=4 plantings=4 readings=20 lots=1" {
		t.Errorf("line = %q", line)
	}
	plots, _ := store.Plots(ctx, "MX")
	if len(plots) != 4 || plots[0].Code != "R1" || !plots[0].AWDEnrolled || plots[0].HouseholdUserID != demoFarmerSub || plots[1].HouseholdUserID != "" ||
		plots[2].Rotation != "RICE_SHRIMP" || plots[2].ShrimpPondCode != "A1" || plots[3].ShrimpPondCode != "A2" || plots[2].AWDEnrolled {
		t.Errorf("plots = %+v", plots)
	}
	closed, plantings, stages, _, _ := store.Season(ctx, "MX", "HT26")
	if closed.Status != "CLOSED" || len(plantings) != 1 || plantings[0].SowedOn != addDays(today, -195) || len(stages) != 6 {
		t.Fatalf("HT26 = %+v %+v %d", closed, plantings, len(stages))
	}
	for _, s := range stages {
		if s.DoneOn == "" {
			t.Errorf("a stage of the closed season is not done: %+v", s)
		}
	}
	open, plantings, stages, _, _ := store.Season(ctx, "MX", "DX2627")
	if open.Status != "OPEN" || len(plantings) != 3 || len(stages) != 18 {
		t.Fatalf("DX2627 = %+v %d %d", open, len(plantings), len(stages))
	}
	sowed := map[string]string{}
	for _, p := range plantings {
		sowed[p.PlotCode] = p.SowedOn
		if p.Variety != "ST25" || p.DurationDays != 95 {
			t.Errorf("planting = %+v", p)
		}
		if p.PlotCode == "R3" && p.ShrimpSeasonCode != "DX-2026" {
			t.Errorf("R3 = %+v", p)
		}
	}
	if sowed["R1"] != addDays(today, -12) || sowed["R2"] != addDays(today, -19) || sowed["R3"] != addDays(today, -5) {
		t.Errorf("sowing days = %v", sowed)
	}
	// the open season's plantings are marked the way AddPlanting leaves them: the sowing that was recorded is done, nothing else yet
	for _, x := range stages {
		if want := x.Stage == "SOWING"; (x.DoneOn != "") != want {
			t.Errorf("a stage of the open season is marked wrongly: %+v", x)
		}
		if x.Stage == "SOWING" && x.DoneOn != sowed[x.PlotCode] {
			t.Errorf("the sowing of %s is done on %s, sown on %s", x.PlotCode, x.DoneOn, sowed[x.PlotCode])
		}
	}
	// R2 tillers tomorrow: the case of season-watch
	due := dueStages(stages, today, 2)
	if len(due) != 1 || due[0].PlotCode != "R2" || due[0].Stage != "TILLERING" || due[0].PlannedOn != addDays(today, 1) {
		t.Errorf("due = %+v", due)
	}
	// the readings stop yesterday and follow the values of the spec, so a reading for today is accepted
	readings, _ := store.Readings(ctx, "MX", "R1", 30, today)
	if len(readings) != 10 || readings[0].MeasuredOn != addDays(today, -1) || readings[len(readings)-1].MeasuredOn != addDays(today, -10) {
		t.Fatalf("R1 readings = %+v", readings)
	}
	want := []int{5, 3, 0, -4, -8, -12, -15, 5, 3, 0}
	for i, r := range readings { // newest first: the list is today-1 ... today-10, the values are given oldest first
		if r.LevelCm != want[len(want)-1-i] || r.PhotoKey != "" {
			t.Errorf("reading %s = %+v", r.MeasuredOn, r)
		}
	}
	if v, _ := store.PlotAWD(ctx, "MX", "R1", today); v.HasReading {
		t.Error("a reading for today exists")
	}
	if _, err := store.AddReading(ctx, "MX", ReadingInput{PlotCode: "R1", MeasuredOn: today, LevelCm: 1, Source: "form"}, today, nil); err != nil {
		t.Errorf("today's reading: %v", err)
	}
	lots, _ := store.Lots(ctx, "MX", 10)
	if len(lots) != 1 || lots[0].WeightKg != 5400 || lots[0].HarvestedOn != addDays(today, -100) || lots[0].SeasonCode != "HT26" {
		t.Errorf("lots = %+v", lots)
	}
	if inputs, _ := store.Inputs(ctx, "MX", "", 10); len(inputs) != 4 {
		t.Errorf("inputs = %d", len(inputs))
	}
}

// Review Focus 5: a rerun, on the same day or a later one, adds nothing; another cooperative gets its own copy.
func TestSeedIsIdempotentAcrossDays(t *testing.T) {
	store, ctx := newFakeStore(), context.Background()
	if _, err := store.Seed(ctx, "MX", "2026-12-01"); err != nil {
		t.Fatal(err)
	}
	for _, day := range []string{"2026-12-01", "2026-12-04", "2027-01-15"} {
		counts, err := store.Seed(ctx, "MX", day)
		if err != nil || counts != (SeedCounts{}) || counts.Line("MX") != "seed-demo MX: nothing added" {
			t.Errorf("rerun on %s = %+v %v", day, counts, err)
		}
	}
	if lots, _ := store.Lots(ctx, "MX", 10); len(lots) != 1 {
		t.Errorf("lots = %d", len(lots))
	}
}

// seed-demo knows the households and the account of the demo cooperative only.
func TestSeedRefusesAnotherCooperative(t *testing.T) {
	for _, htx := range []string{"MX"} {
		if err := checkSeedHtx(htx); err != nil {
			t.Errorf("%s: %v", htx, err)
		}
	}
	for _, htx := range []string{"LN", "TC", "ST", "", "mx", "MXX"} {
		if err := checkSeedHtx(htx); err == nil {
			t.Errorf("%q was accepted", htx)
		}
	}
}

// The plan satisfies the rules of the tables on its own (a CHECK would be a 500 on a real database).
func TestDemoPlanSatisfiesTheValidators(t *testing.T) {
	plan := demoPlan("2026-12-01")
	for _, p := range plan.Plots {
		if err := validatePlot(p); err != nil {
			t.Errorf("plot %s: %v", p.Code, err)
		}
	}
	for _, s := range plan.Seasons {
		if err := validateSeason(s); err != nil {
			t.Errorf("season %s: %v", s.Code, err)
		}
	}
	for _, p := range plan.Plantings {
		if err := validatePlanting(p); err != nil {
			t.Errorf("planting %s/%s: %v", p.SeasonCode, p.PlotCode, err)
		}
	}
	for _, r := range plan.Readings {
		if err := validateReading(ReadingInput{PlotCode: r.PlotCode, LevelCm: r.LevelCm, Source: "form"}); err != nil {
			t.Errorf("reading: %v", err)
		}
	}
	for _, in := range plan.Inputs {
		if err := validateInput(in); err != nil {
			t.Errorf("input: %v", err)
		}
	}
	for _, l := range plan.Lots {
		if err := validateLot(LotInput{WeightKg: l.WeightKg}); err != nil {
			t.Errorf("lot: %v", err)
		}
	}
}
