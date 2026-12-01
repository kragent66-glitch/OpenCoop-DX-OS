// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestStageDatesFollowTheCalendar(t *testing.T) {
	got := stageDates("2026-12-01", 95)
	want := []StageDate{{"SOWING", "2026-12-01"}, {"TILLERING", "2026-12-21"}, {"PANICLE", "2027-01-15"}, {"FLOWERING", "2027-02-04"}, {"RIPENING", "2027-02-19"}, {"HARVEST", "2027-03-06"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("stageDates(95) = %v, want %v", got, want)
	}
	// N = 95 is +0, +20, +45, +65, +80, +95 days.
	for i, offset := range []int{0, 20, 45, 65, 80, 95} {
		if got[i].PlannedOn != addDays("2026-12-01", offset) {
			t.Errorf("stage %s = %s, want +%d days", got[i].Stage, got[i].PlannedOn, offset)
		}
	}
}

func TestStageDatesAreStrictlyIncreasingAtTheLimits(t *testing.T) {
	for n := 80; n <= 150; n++ {
		stages := stageDates("2026-12-01", n)
		if len(stages) != 6 {
			t.Fatalf("N=%d: %d stages", n, len(stages))
		}
		for i := 1; i < len(stages); i++ {
			if stages[i].PlannedOn <= stages[i-1].PlannedOn {
				t.Fatalf("N=%d: %s (%s) is not after %s (%s)", n, stages[i].Stage, stages[i].PlannedOn, stages[i-1].Stage, stages[i-1].PlannedOn)
			}
		}
		if stages[5].PlannedOn != addDays("2026-12-01", n) {
			t.Errorf("N=%d: HARVEST is %s", n, stages[5].PlannedOn)
		}
	}
	for _, c := range []struct {
		day string
		n   int
	}{{"2026-12-01", 79}, {"2026-12-01", 151}, {"not a date", 95}, {"", 95}} {
		if stageDates(c.day, c.n) != nil {
			t.Errorf("stageDates(%q, %d) must be nil", c.day, c.n)
		}
	}
}

func TestDueStages(t *testing.T) {
	today := "2026-12-01"
	stages := []Stage{
		{PlotCode: "R1", Stage: "TILLERING", PlannedOn: "2026-12-03"},                     // due in 2 days
		{PlotCode: "R1", Stage: "PANICLE", PlannedOn: "2026-12-03", DoneOn: "2026-12-02"}, // done: dropped
		{PlotCode: "R2", Stage: "SOWING", PlannedOn: "2026-12-01"},                        // today: in
		{PlotCode: "R2", Stage: "TILLERING", PlannedOn: "2026-12-03"},                     // edge: in
		{PlotCode: "R3", Stage: "TILLERING", PlannedOn: "2026-12-04"},                     // after the edge: out
		{PlotCode: "R3", Stage: "SOWING", PlannedOn: "2026-11-30"},                        // overdue is not "due soon": out
	}
	got := dueStages(stages, today, 2)
	if len(got) != 3 || got[0].PlotCode != "R1" || got[1].Stage != "SOWING" || got[2].PlotCode != "R2" || got[2].Stage != "TILLERING" {
		t.Fatalf("dueStages = %+v", got)
	}
	if len(dueStages(nil, today, 2)) != 0 {
		t.Error("no stages must give none")
	}
}

func TestWindows(t *testing.T) {
	today := "2026-12-01"
	for _, c := range []struct {
		day  string
		back int
		want bool
	}{
		{"2026-12-01", measureBackDays, true}, {"2026-11-28", measureBackDays, true}, {"2026-11-27", measureBackDays, false}, {"2026-12-02", measureBackDays, false},
		{"2026-12-01", inputBackDays, true}, {"2026-11-24", inputBackDays, true}, {"2026-11-23", inputBackDays, false}, {"2026-12-02", inputBackDays, false},
		{"2026-11-24", harvestBackDays, true}, {"2026-11-23", harvestBackDays, false},
		{"", inputBackDays, false}, {"not a date", inputBackDays, false}, {"2026-13-40", inputBackDays, false}, {"2026-12-1", inputBackDays, false},
	} {
		if got := inWindow(c.day, today, c.back); got != c.want {
			t.Errorf("inWindow(%q, back %d) = %v, want %v", c.day, c.back, got, c.want)
		}
	}
	if measureBackDays != 3 || inputBackDays != 7 || harvestBackDays != 7 {
		t.Error("the windows of the spec are 3, 7 and 7 days")
	}
	if addDays("2026-12-30", 3) != "2027-01-02" || addDays("2026-03-01", -1) != "2026-02-28" || addDays("junk", 1) != "" {
		t.Error("addDays crosses a month or a year wrongly")
	}
}

// Review Focus 3: 17:30 UTC on 1 December is already 2 December in Vietnam.
func TestVietnamDayIsNotTheUTCDay(t *testing.T) {
	today := vnDay(time.Date(2026, 12, 1, 17, 30, 0, 0, time.UTC))
	if today != "2026-12-02" {
		t.Fatalf("vnDay = %q, want 2026-12-02", today)
	}
	if !inWindow("2026-12-02", today, measureBackDays) || inWindow("2026-11-28", today, measureBackDays) || !inWindow("2026-11-29", today, measureBackDays) {
		t.Error("the AWD window did not move with the Vietnam day")
	}
	if inWindow("2026-11-24", today, inputBackDays) || !inWindow("2026-11-25", today, inputBackDays) {
		t.Error("the input window did not move with the Vietnam day")
	}
	if vnDay(time.Date(2026, 12, 1, 16, 59, 0, 0, time.UTC)) != "2026-12-01" {
		t.Error("16:59 UTC is still 1 December in Vietnam")
	}
}

func TestRotationValid(t *testing.T) {
	for _, c := range []struct {
		rotation, pond string
		want           bool
	}{
		{"RICE_ONLY", "", true}, {"RICE_ONLY", "A1", false}, {"RICE_SHRIMP", "A1", true}, {"RICE_SHRIMP", "", true},
		{"RICE_SHRIMP", "-bad", false}, {"RICE_SHRIMP", "a b", false}, {"SHRIMP", "", false}, {"", "", false},
	} {
		if got := rotationValid(c.rotation, c.pond); got != c.want {
			t.Errorf("rotationValid(%q, %q) = %v, want %v", c.rotation, c.pond, got, c.want)
		}
	}
}

func TestAwdVerdict(t *testing.T) {
	plot := Plot{Code: "R1", Active: true, AWDEnrolled: true}
	if ok, reason := awdVerdict(plot, false); !ok || reason != "" {
		t.Errorf("an active AWD plot with no reading = %v, %q", ok, reason)
	}
	for name, c := range map[string]struct {
		plot Plot
		has  bool
	}{
		"stopped":    {Plot{Code: "R1", Active: false, AWDEnrolled: true}, false},
		"not in AWD": {Plot{Code: "R1", Active: true, AWDEnrolled: false}, false},
		"read today": {plot, true},
	} {
		ok, reason := awdVerdict(c.plot, c.has)
		if ok || !strings.Contains(reason, "R1") {
			t.Errorf("%s: got (%v, %q), want a refusal naming the plot", name, ok, reason)
		}
	}
}

func TestLotCode(t *testing.T) {
	if got := lotCode("R1", "2026-12-01", 3); got != "R1-261201-3" {
		t.Errorf("lotCode = %q", got)
	}
}

func TestSowedOutsideSeason(t *testing.T) {
	season := Season{SowFrom: "2026-11-01", SowTo: "2026-12-15"}
	for day, want := range map[string]bool{"2026-11-01": false, "2026-12-15": false, "2026-10-31": true, "2026-12-16": true} {
		if got := sowedOutsideSeason(season, day); got != want {
			t.Errorf("sowedOutsideSeason(%s) = %v, want %v", day, got, want)
		}
	}
}

func TestHarvestEventIsSmallAndHasNoNameOrMoney(t *testing.T) {
	moisture := 14.5
	lot := RiceLot{Code: "R1-261201-1", SeasonCode: "DX2627", PlotCode: "R1", HarvestedOn: "2026-12-01", WeightKg: 4200, MoisturePct: &moisture,
		RecordedBySub: "u-1", RecordedByName: "Nguyễn Thị Hoa"}
	topic, subject, payload := harvestEvent(lot, "hh-7")
	if topic != "harvest_lot.recorded" || subject != "harvest_lot:R1-261201-1" {
		t.Fatalf("topic %q, subject %q", topic, subject)
	}
	want := map[string]any{"lot_code": "R1-261201-1", "season_code": "DX2627", "plot_code": "R1", "household_id": "hh-7", "weight_kg": 4200}
	if !reflect.DeepEqual(payload, want) {
		t.Errorf("payload = %v, want %v", payload, want)
	}
	raw, err := json.Marshal(payload)
	if err != nil || len(raw) >= 4096 {
		t.Fatalf("payload JSON: %v, %d bytes", err, len(raw))
	}
	for _, leak := range []string{"Hoa", "u-1", "name", "money", "price", "moisture", "recorded"} {
		if strings.Contains(string(raw), leak) {
			t.Errorf("the payload carries %q: %s", leak, raw)
		}
	}
	// A plot with no household sends a null id, not an empty string.
	if _, _, p := harvestEvent(lot, ""); p["household_id"] != nil {
		t.Errorf("household_id without a household = %v, want nil", p["household_id"])
	}
}

func TestValidators(t *testing.T) {
	rule := func(err error) bool { _, ok := err.(*RuleError); return ok }
	good := Plot{Code: "R1", Name: "Ruộng 1", Rotation: "RICE_ONLY"}
	if err := validatePlot(good); err != nil {
		t.Errorf("valid plot: %v", err)
	}
	for name, p := range map[string]Plot{
		"bad code":      {Code: "-R1", Name: "x", Rotation: "RICE_ONLY"},
		"empty name":    {Code: "R1", Name: "", Rotation: "RICE_ONLY"},
		"negative area": {Code: "R1", Name: "x", Rotation: "RICE_ONLY", AreaM2: -1},
		"pond on rice":  {Code: "R1", Name: "x", Rotation: "RICE_ONLY", ShrimpPondCode: "A1"},
	} {
		if err := validatePlot(p); !rule(err) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if err := validateSeason(Season{Code: "DX2627", Name: "Đông Xuân", SowFrom: "2026-11-01", SowTo: "2026-12-15"}); err != nil {
		t.Errorf("valid season: %v", err)
	}
	for name, s := range map[string]Season{
		"lower case": {Code: "dx", Name: "x", SowFrom: "2026-11-01", SowTo: "2026-12-15"},
		"reversed":   {Code: "DX2627", Name: "x", SowFrom: "2026-12-15", SowTo: "2026-11-01"},
		"bad date":   {Code: "DX2627", Name: "x", SowFrom: "2026-11-1", SowTo: "2026-12-15"},
	} {
		if err := validateSeason(s); !rule(err) {
			t.Errorf("%s: %v", name, err)
		}
	}
	for n, ok := range map[int]bool{79: false, 80: true, 150: true, 151: false} {
		err := validatePlanting(Planting{Variety: "ST25", DurationDays: n, SowedOn: "2026-12-01"})
		if (err == nil) != ok {
			t.Errorf("duration %d: %v", n, err)
		}
	}
	// Caps return a RuleError before the database can raise a constraint error.
	for name, err := range map[string]error{
		"level -51":      validateReading(ReadingInput{PlotCode: "R1", LevelCm: -51, Source: "form"}),
		"level 51":       validateReading(ReadingInput{PlotCode: "R1", LevelCm: 51, Source: "form"}),
		"message no ok":  validateReading(ReadingInput{PlotCode: "R1", Source: "message"}),
		"form with ok":   validateReading(ReadingInput{PlotCode: "R1", Source: "form", ApprovedBySub: "m"}),
		"photo key long": validateReading(ReadingInput{PlotCode: "R1", Source: "form", PhotoKey: strings.Repeat("k", 300)}),
		"weight 0":       validateLot(LotInput{WeightKg: 0}),
		"weight 200001":  validateLot(LotInput{WeightKg: 200001}),
		"moisture 4.9":   validateLot(LotInput{WeightKg: 1, MoisturePct: ptr(4.9)}),
		"moisture 40.1":  validateLot(LotInput{WeightKg: 1, MoisturePct: ptr(40.1)}),
		"amount 0":       validateInput(InputInput{Kind: "SEED", Product: "x", Unit: "kg", Amount: 0}),
		"amount tiny":    validateInput(InputInput{Kind: "SEED", Product: "x", Unit: "kg", Amount: 0.0004}),
		"amount huge":    validateInput(InputInput{Kind: "SEED", Product: "x", Unit: "kg", Amount: 1e9}),
		"kind":           validateInput(InputInput{Kind: "WATER", Product: "x", Unit: "kg", Amount: 1}),
		"unit":           validateInput(InputInput{Kind: "SEED", Product: "x", Unit: "t", Amount: 1}),
	} {
		if !rule(err) {
			t.Errorf("%s: got %v, want a *RuleError", name, err)
		}
	}
	for name, err := range map[string]error{
		"level -50":    validateReading(ReadingInput{PlotCode: "R1", LevelCm: -50, Source: "form"}),
		"level 50":     validateReading(ReadingInput{PlotCode: "R1", LevelCm: 50, Source: "message", ApprovedBySub: "m"}),
		"weight max":   validateLot(LotInput{WeightKg: 200000, MoisturePct: ptr(40.0)}),
		"moisture 5":   validateLot(LotInput{WeightKg: 1, MoisturePct: ptr(5.0)}),
		"amount 0.001": validateInput(InputInput{Kind: "FERTILIZER", Product: "NPK", Unit: "kg", Amount: 0.001}),
	} {
		if err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func ptr[T any](v T) *T { return &v }

// Postgres refuses year 0, so a date before 2000 is a RuleError before it, not a 500 from the database.
func TestDatesBefore2000AreARuleError(t *testing.T) {
	for day, want := range map[string]bool{"2000-01-01": true, "1999-12-31": false, "0000-01-01": false, "0001-06-15": false, "2026-12-01": true} {
		if validDate(day) != want {
			t.Errorf("validDate(%q) = %v, want %v", day, !want, want)
		}
	}
	rule := func(err error) bool { _, ok := err.(*RuleError); return ok }
	if !rule(validateSeason(Season{Code: "DX2627", Name: "x", SowFrom: "0000-01-01", SowTo: "2026-12-15"})) {
		t.Error("a season starting in year 0 is not a RuleError")
	}
	if !rule(validatePlanting(Planting{Variety: "ST25", DurationDays: 95, SowedOn: "1999-01-01"})) {
		t.Error("a sowing in 1999 is not a RuleError")
	}
	var store PgStore
	one := "0000-01-01"
	if err := store.SaveStage(context.Background(), "MX", "S", "R1", "SOWING", &one, nil); !rule(err) {
		t.Errorf("a stage planned in year 0: %v", err)
	}
	if err := store.SaveStage(context.Background(), "MX", "S", "R1", "SOWING", nil, &one); !rule(err) {
		t.Errorf("a stage done in year 0: %v", err)
	}
}
