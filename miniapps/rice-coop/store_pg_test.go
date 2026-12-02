// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

// Runs the pgx store against a throwaway PostgreSQL, only when RICE_TEST_DB_URL is set (the normal run has no database):
//
//	RICE_TEST_DB_URL=postgresql://user:password@127.0.0.1:5432/db go test -run PG ./...
//
// Every test creates its own schema, applies migrations/001_init.sql in it and drops it at the end. The db-integration job of the
// CI runs them (scripts/db-integration.sh); the SQL text tests in store_test.go pin the lock order on every run.
func pgStore(t *testing.T) *PgStore {
	t.Helper()
	raw := os.Getenv("RICE_TEST_DB_URL")
	if raw == "" {
		t.Skip("RICE_TEST_DB_URL is not set")
	}
	if !localDSN(raw) {
		t.Fatal("RICE_TEST_DB_URL must point at 127.0.0.1 or localhost only (no ?host=, no fallback host): this test creates and drops a schema")
	}
	ctx := context.Background()
	schema := fmt.Sprintf("rice_t_%d", time.Now().UnixNano())
	files, err := filepath.Glob("migrations/*.sql") // Glob sorts: 001, 002, ...
	if err != nil || len(files) == 0 {
		t.Fatal("no migration found")
	}
	var migration []byte
	for _, file := range files {
		part, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		migration = append(append(migration, part...), '\n')
	}
	admin, err := pgx.Connect(ctx, raw)
	if err != nil {
		t.Fatal("could not connect to the test database")
	}
	defer admin.Close(ctx)
	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+schema+"; SET search_path TO "+schema+";\n"+string(migration)); err != nil {
		t.Fatalf("migration: %v", err)
	}
	store, err := NewPgStore(ctx, raw, schema)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		store.Close()
		if drop, err := pgx.Connect(ctx, raw); err == nil {
			_, _ = drop.Exec(ctx, "DROP SCHEMA "+schema+" CASCADE")
			drop.Close(ctx)
		}
	})
	return store
}

// pgFixture saves an AWD plot R1 of household hh-1 (account u-farmer), an open season DX2627 and returns the Vietnam day.
func pgFixture(t *testing.T, store *PgStore, htx string) string {
	t.Helper()
	ctx := context.Background()
	today := vnDay(time.Now())
	if err := store.SavePlot(ctx, htx, Plot{Code: "R1", Name: "Ruộng 1", HouseholdID: "hh-1", HouseholdUserID: "u-farmer", AreaM2: 3600, AWDEnrolled: true, Rotation: "RICE_ONLY"}); err != nil {
		t.Fatal(err)
	}
	if err := store.SaveSeason(ctx, htx, Season{Code: "DX2627", Name: "Đông Xuân", SowFrom: addDays(today, -30), SowTo: addDays(today, 30)}); err != nil {
		t.Fatal(err)
	}
	return today
}

func plantR1(t *testing.T, store *PgStore, htx, today string) {
	t.Helper()
	if err := store.AddPlanting(context.Background(), htx, Planting{SeasonCode: "DX2627", PlotCode: "R1", Variety: "ST25", DurationDays: 95, SowedOn: addDays(today, -10)}, today, "o1", "Cán bộ"); err != nil {
		t.Fatal(err)
	}
}

func readingOn(plot, day string, level int) ReadingInput {
	return ReadingInput{PlotCode: plot, MeasuredOn: day, LevelCm: level, Source: "form", RecordedBySub: "u1", RecordedByName: "An"}
}

func TestPGSecondReadingOnTheSameDayIsRefused(t *testing.T) {
	store, ctx, htx := pgStore(t), context.Background(), "PGA"
	today := pgFixture(t, store, htx)
	first, err := store.AddReading(ctx, htx, readingOn("R1", today, -12), today, nil)
	if err != nil || first.ID == "" || first.LevelCm != -12 || first.MeasuredOn != today || first.RecordedByName != "An" {
		t.Fatalf("first reading = %+v, %v", first, err)
	}
	var dup *DuplicateReadingError
	if _, err := store.AddReading(ctx, htx, readingOn("R1", today, -3), today, nil); !errors.As(err, &dup) || dup.Plot != "R1" || dup.Day != today {
		t.Fatalf("second reading the same day: %v", err)
	}
	// Another day, and the same day in another cooperative, are fine.
	if _, err := store.AddReading(ctx, htx, readingOn("R1", addDays(today, -1), 4), today, nil); err != nil {
		t.Errorf("reading of yesterday: %v", err)
	}
	// The kept reading is the first one, unchanged (readings are evidence).
	got, found, err := store.Reading(ctx, htx, first.ID)
	if err != nil || !found || got.LevelCm != -12 {
		t.Errorf("Reading = %+v, %v, %v", got, found, err)
	}
	if _, found, _ := store.Reading(ctx, "OTHER", first.ID); found {
		t.Error("a reading is visible from another cooperative")
	}
	if _, found, err := store.Reading(ctx, htx, "not-a-uuid"); found || err != nil {
		t.Errorf("a bad id = %v, %v", found, err)
	}
	// A plot that is not in AWD, a stopped plot and a missing plot take no reading.
	if err := store.SavePlot(ctx, htx, Plot{Code: "R2", Name: "Ruộng 2", Rotation: "RICE_ONLY"}); err != nil {
		t.Fatal(err)
	}
	var rule *RuleError
	if _, err := store.AddReading(ctx, htx, readingOn("R2", today, 1), today, nil); !errors.As(err, &rule) {
		t.Errorf("reading on a plot outside AWD: %v", err)
	}
	if _, err := store.AddReading(ctx, htx, readingOn("NOPE", today, 1), today, nil); !errors.As(err, &rule) {
		t.Errorf("reading on a missing plot: %v", err)
	}
	// The verdict and the lists.
	if v, err := store.PlotAWD(ctx, htx, "R1", today); err != nil || !v.Known || !v.Active || !v.AWD || !v.HasReading {
		t.Errorf("verdict with a reading = %+v, %v", v, err)
	}
	if v, _ := store.PlotAWD(ctx, htx, "R1", addDays(today, -5)); v.HasReading {
		t.Errorf("verdict of a day with none = %+v", v)
	}
	if v, _ := store.PlotAWD(ctx, htx, "NOPE", today); v.Known {
		t.Error("a missing plot is known")
	}
	if list, err := store.Readings(ctx, htx, "R1", 14, today); err != nil || len(list) != 2 || list[0].MeasuredOn != today {
		t.Errorf("Readings = %+v, %v", list, err)
	}
	if list, _ := store.Readings(ctx, htx, "", 14, today); len(list) != 2 {
		t.Errorf("Readings of every plot = %d", len(list))
	}
	// A reading of 14 days back is outside "the last 14 days" of today, and inside it for the day before.
	if _, err := store.pool.Exec(ctx, `INSERT INTO water_readings (htx_code, plot_code, measured_on, level_cm, source, recorded_by_sub, recorded_by_name) VALUES ($1, 'R1', $2::date, 0, 'form', 'u', 'n')`, htx, addDays(today, -14)); err != nil {
		t.Fatal(err)
	}
	if list, _ := store.Readings(ctx, htx, "R1", 14, today); len(list) != 2 {
		t.Errorf("a reading 14 days back is inside the last 14 days: %d", len(list))
	}
	if list, _ := store.Readings(ctx, htx, "R1", 14, addDays(today, -1)); len(list) != 2 { // yesterday, 14 days back, and not today's
		t.Errorf("readings counted from yesterday = %d", len(list))
	}
	if list, _ := store.Readings(ctx, "OTHER", "", 14, today); len(list) != 0 {
		t.Errorf("Readings of another cooperative = %d", len(list))
	}
	if err := store.DeactivatePlot(ctx, htx, "R1"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AddReading(ctx, htx, readingOn("R1", addDays(today, -2), 1), today, nil); !errors.As(err, &rule) {
		t.Errorf("reading on a stopped plot: %v", err)
	}
	if v, _ := store.PlotAWD(ctx, htx, "R1", today); !v.Known || v.Active {
		t.Errorf("verdict of a stopped plot = %+v", v)
	}
}

func TestPGAddPlantingMakesSixStagesAndKeepsALateSowing(t *testing.T) {
	store, ctx, htx := pgStore(t), context.Background(), "PGB"
	today := pgFixture(t, store, htx)
	sowed := addDays(today, -10)
	plantR1(t, store, htx, today)
	season, plantings, stages, found, err := store.Season(ctx, htx, "DX2627")
	if err != nil || !found || season.Status != "OPEN" || len(plantings) != 1 || len(stages) != 6 {
		t.Fatalf("Season = %+v, %d plantings, %d stages, %v, %v", season, len(plantings), len(stages), found, err)
	}
	if plantings[0].PlotCode != "R1" || plantings[0].SowedOn != sowed || plantings[0].DurationDays != 95 {
		t.Errorf("planting = %+v", plantings[0])
	}
	want := stageDates(sowed, 95)
	byStage := map[string]Stage{}
	for _, s := range stages {
		byStage[s.Stage] = s
	}
	for _, w := range want {
		if got := byStage[w.Stage]; got.PlannedOn != w.PlannedOn || (got.DoneOn != "") != (w.Stage == "SOWING") || got.PlotCode != "R1" || got.SeasonCode != "DX2627" {
			t.Errorf("stage %s = %+v, want planned %s", w.Stage, got, w.PlannedOn)
		}
	}
	var rule *RuleError
	if err := store.AddPlanting(ctx, htx, Planting{SeasonCode: "DX2627", PlotCode: "R1", Variety: "ST25", DurationDays: 95, SowedOn: sowed}, today, "o1", "n"); !errors.As(err, &rule) {
		t.Errorf("a second planting of the same plot: %v", err)
	}
	// A sowing outside the season window is stored, not refused; the page reads the flag from the window.
	if err := store.SavePlot(ctx, htx, Plot{Code: "R3", Name: "Ruộng 3", Rotation: "RICE_ONLY"}); err != nil {
		t.Fatal(err)
	}
	late := addDays(today, 40)
	if err := store.AddPlanting(ctx, htx, Planting{SeasonCode: "DX2627", PlotCode: "R3", Variety: "ST25", DurationDays: 80, SowedOn: late}, today, "o1", "n"); err != nil {
		t.Fatalf("a late sowing was refused: %v", err)
	}
	season, plantings, _, _, _ = store.Season(ctx, htx, "DX2627")
	if len(plantings) != 2 || !sowedOutsideSeason(season, late) || sowedOutsideSeason(season, sowed) {
		t.Errorf("window flag: plantings %d, season %+v", len(plantings), season)
	}
	// A missing plot or season leaves nothing behind (no half-saved planting).
	if err := store.AddPlanting(ctx, htx, Planting{SeasonCode: "DX2627", PlotCode: "NOPE", Variety: "ST25", DurationDays: 95, SowedOn: sowed}, today, "o1", "n"); !errors.As(err, &rule) {
		t.Errorf("planting on a missing plot: %v", err)
	}
	if err := store.AddPlanting(ctx, htx, Planting{SeasonCode: "NOPE", PlotCode: "R3", Variety: "ST25", DurationDays: 95, SowedOn: sowed}, today, "o1", "n"); !errors.As(err, &rule) {
		t.Errorf("planting in a missing season: %v", err)
	}
	// Stages: move a planned day, mark one done, clear it again.
	moved, done := addDays(sowed, 22), addDays(sowed, 21)
	if err := store.SaveStage(ctx, htx, "DX2627", "R1", "TILLERING", &moved, &done); err != nil {
		t.Fatal(err)
	}
	_, _, stages, _, _ = store.Season(ctx, htx, "DX2627")
	for _, s := range stages {
		if s.PlotCode == "R1" && s.Stage == "TILLERING" && (s.PlannedOn != moved || s.DoneOn != done) {
			t.Errorf("stage after the edit = %+v", s)
		}
	}
	empty := ""
	if err := store.SaveStage(ctx, htx, "DX2627", "R1", "TILLERING", nil, &empty); err != nil {
		t.Fatal(err)
	}
	_, _, stages, _, _ = store.Season(ctx, htx, "DX2627")
	for _, s := range stages {
		if s.PlotCode == "R1" && s.Stage == "TILLERING" && (s.PlannedOn != moved || s.DoneOn != "") {
			t.Errorf("stage after clearing = %+v", s)
		}
	}
	if err := store.SaveStage(ctx, htx, "DX2627", "R1", "NOPE", &moved, nil); !errors.As(err, &rule) {
		t.Errorf("unknown stage: %v", err)
	}
	if err := store.SaveStage(ctx, htx, "OTHER", "R1", "TILLERING", &moved, nil); !errors.As(err, &rule) {
		t.Errorf("stage of another cooperative's season: %v", err)
	}
	// The window of a season is editable only while it has no planting.
	if err := store.SaveSeason(ctx, htx, Season{Code: "DX2627", Name: "Đông Xuân 2026–2027", SowFrom: addDays(today, -30), SowTo: addDays(today, 30)}); err != nil {
		t.Errorf("renaming a season with plantings: %v", err)
	}
	if err := store.SaveSeason(ctx, htx, Season{Code: "DX2627", Name: "x", SowFrom: addDays(today, -31), SowTo: addDays(today, 30)}); !errors.As(err, &rule) {
		t.Errorf("moving the window of a season with plantings: %v", err)
	}
	if err := store.SaveSeason(ctx, htx, Season{Code: "HT27", Name: "Hè Thu", SowFrom: addDays(today, 60), SowTo: addDays(today, 90)}); err != nil {
		t.Fatal(err)
	}
	if err := store.SaveSeason(ctx, htx, Season{Code: "HT27", Name: "Hè Thu", SowFrom: addDays(today, 61), SowTo: addDays(today, 91)}); err != nil {
		t.Errorf("moving the window of an empty season: %v", err)
	}
	if list, err := store.Seasons(ctx, htx); err != nil || len(list) != 2 {
		t.Errorf("Seasons = %+v, %v", list, err)
	}
}

func TestPGClosedSeasonRefusesPlantingInputAndLotButTakesAReading(t *testing.T) {
	store, ctx, htx := pgStore(t), context.Background(), "PGC"
	today := pgFixture(t, store, htx)
	plantR1(t, store, htx, today)
	if err := store.SavePlot(ctx, htx, Plot{Code: "R2", Name: "Ruộng 2", AWDEnrolled: true, Rotation: "RICE_ONLY"}); err != nil {
		t.Fatal(err)
	}
	if err := store.CloseSeason(ctx, htx, "DX2627"); err != nil {
		t.Fatal(err)
	}
	var closed *SeasonClosedError
	if err := store.AddPlanting(ctx, htx, Planting{SeasonCode: "DX2627", PlotCode: "R2", Variety: "ST25", DurationDays: 95, SowedOn: today}, today, "o1", "n"); !errors.As(err, &closed) {
		t.Errorf("planting in a closed season: %v", err)
	}
	if _, err := store.AddInput(ctx, htx, InputInput{SeasonCode: "DX2627", PlotCode: "R1", AppliedOn: today, Kind: "FERTILIZER", Product: "NPK", Unit: "kg", Amount: 5, RecordedBySub: "u1", RecordedByName: "An"}, today); !errors.As(err, &closed) || closed.Season != "DX2627" {
		t.Errorf("input in a closed season: %v", err)
	}
	if _, err := store.AddLot(ctx, htx, LotInput{SeasonCode: "DX2627", PlotCode: "R1", HarvestedOn: today, WeightKg: 100, RecordedBySub: "u1", RecordedByName: "An"}, today, nil); !errors.As(err, &closed) {
		t.Errorf("lot in a closed season: %v", err)
	}
	// An AWD reading belongs to the plot, not to the season: it is taken.
	if _, err := store.AddReading(ctx, htx, readingOn("R1", today, -5), today, nil); err != nil {
		t.Errorf("reading with the season closed: %v", err)
	}
	if got, _, _, _, _ := store.Season(ctx, htx, "DX2627"); got.Status != "CLOSED" {
		t.Errorf("status = %s", got.Status)
	}
	// Nothing was written by the refused calls.
	if _, _, stages, _, _ := store.Season(ctx, htx, "DX2627"); len(stages) != 6 {
		t.Errorf("stages = %d", len(stages))
	}
	if inputs, _ := store.Inputs(ctx, htx, "", 10); len(inputs) != 0 {
		t.Errorf("inputs = %d", len(inputs))
	}
	if lots, _ := store.Lots(ctx, htx, 10); len(lots) != 0 {
		t.Errorf("lots = %d", len(lots))
	}
}

func TestPGAddLotMarksHarvestDoneAndNumbersLots(t *testing.T) {
	store, ctx, htx := pgStore(t), context.Background(), "PGD"
	today := pgFixture(t, store, htx)
	plantR1(t, store, htx, today)
	day := addDays(today, -1)
	var seen TxResult
	moisture := 14.5
	lot, err := store.AddLot(ctx, htx, LotInput{SeasonCode: "DX2627", PlotCode: "R1", HarvestedOn: day, WeightKg: 4200, MoisturePct: &moisture, RecordedBySub: "o1", RecordedByName: "Cán bộ"}, today,
		func(_ context.Context, written TxResult) error { seen = written; return nil })
	if err != nil {
		t.Fatal(err)
	}
	if lot.Code != lotCode("R1", day, 1) || lot.WeightKg != 4200 || lot.MoisturePct == nil || *lot.MoisturePct != 14.5 || lot.HarvestedOn != day {
		t.Errorf("lot = %+v", lot)
	}
	if seen.Lot == nil || seen.Lot.Code != lot.Code || seen.HouseholdID != "hh-1" {
		t.Errorf("the hook saw %+v", seen)
	}
	_, _, stages, _, _ := store.Season(ctx, htx, "DX2627")
	for _, s := range stages {
		if s.Stage == "HARVEST" && s.DoneOn != day {
			t.Errorf("HARVEST done_on = %q, want %s", s.DoneOn, day)
		}
		if s.Stage != "HARVEST" && s.Stage != "SOWING" && s.DoneOn != "" {
			t.Errorf("stage %s was marked done", s.Stage)
		}
	}
	second, err := store.AddLot(ctx, htx, LotInput{SeasonCode: "DX2627", PlotCode: "R1", HarvestedOn: day, WeightKg: 100, RecordedBySub: "o1", RecordedByName: "Cán bộ"}, today, nil)
	if err != nil || second.Code != lotCode("R1", day, 2) || second.MoisturePct != nil {
		t.Errorf("second lot = %+v, %v", second, err)
	}
	if lots, err := store.Lots(ctx, htx, 10); err != nil || len(lots) != 2 {
		t.Errorf("Lots = %+v, %v", lots, err)
	}
	if lots, _ := store.Lots(ctx, "OTHER", 10); len(lots) != 0 {
		t.Errorf("lots of another cooperative = %d", len(lots))
	}
	// A plot with no planting in the season has nothing to harvest.
	if err := store.SavePlot(ctx, htx, Plot{Code: "R9", Name: "Ruộng 9", Rotation: "RICE_ONLY"}); err != nil {
		t.Fatal(err)
	}
	var rule *RuleError
	if _, err := store.AddLot(ctx, htx, LotInput{SeasonCode: "DX2627", PlotCode: "R9", HarvestedOn: day, WeightKg: 100}, today, nil); !errors.As(err, &rule) {
		t.Errorf("lot on an unplanted plot: %v", err)
	}
	if _, err := store.AddInput(ctx, htx, InputInput{SeasonCode: "DX2627", PlotCode: "R9", AppliedOn: day, Kind: "SEED", Product: "ST25", Unit: "kg", Amount: 80}, today); !errors.As(err, &rule) {
		t.Errorf("input on an unplanted plot: %v", err)
	}
}

// A failing hook (the core did not take the audit entry or the event) leaves nothing behind: no lot, no HARVEST mark, no reading.
func TestPGHookFailureRollsEverythingBack(t *testing.T) {
	store, ctx, htx := pgStore(t), context.Background(), "PGE"
	today := pgFixture(t, store, htx)
	plantR1(t, store, htx, today)
	boom := func(context.Context, TxResult) error { return errors.New("core down") }
	var refused *CoreNotAccepted
	if _, err := store.AddLot(ctx, htx, LotInput{SeasonCode: "DX2627", PlotCode: "R1", HarvestedOn: today, WeightKg: 100, RecordedBySub: "o1", RecordedByName: "n"}, today, boom); !errors.As(err, &refused) {
		t.Fatalf("lot with a failing hook: %v", err)
	}
	if lots, _ := store.Lots(ctx, htx, 10); len(lots) != 0 {
		t.Errorf("a lot survived the rollback: %+v", lots)
	}
	_, _, stages, _, _ := store.Season(ctx, htx, "DX2627")
	for _, s := range stages {
		if s.Stage != "SOWING" && s.DoneOn != "" {
			t.Errorf("stage %s survived the rollback as done", s.Stage)
		}
	}
	if _, err := store.AddReading(ctx, htx, readingOn("R1", today, 2), today, boom); !errors.As(err, &refused) {
		t.Fatalf("reading with a failing hook: %v", err)
	}
	if list, _ := store.Readings(ctx, htx, "", 14, today); len(list) != 0 {
		t.Errorf("a reading survived the rollback: %+v", list)
	}
	// The day is free again: a retry works.
	if _, err := store.AddReading(ctx, htx, readingOn("R1", today, 2), today, nil); err != nil {
		t.Errorf("retry: %v", err)
	}
}

func TestPGLotNumbersAreUniqueUnderConcurrency(t *testing.T) {
	store, ctx, htx := pgStore(t), context.Background(), "PGF"
	today := pgFixture(t, store, htx)
	plantR1(t, store, htx, today)
	const writers = 6
	var wait sync.WaitGroup
	codes := make(chan string, writers)
	errs := make(chan error, writers)
	for i := 0; i < writers; i++ {
		wait.Add(1)
		go func() {
			defer wait.Done()
			lot, err := store.AddLot(ctx, htx, LotInput{SeasonCode: "DX2627", PlotCode: "R1", HarvestedOn: today, WeightKg: 10, RecordedBySub: "o1", RecordedByName: "n"}, today, nil)
			if err != nil {
				errs <- err
				return
			}
			codes <- lot.Code
		}()
	}
	wait.Wait()
	close(codes)
	close(errs)
	for err := range errs {
		t.Errorf("a concurrent lot failed: %v", err)
	}
	seen := map[string]bool{}
	for c := range codes {
		if seen[c] {
			t.Errorf("code %s given twice", c)
		}
		seen[c] = true
	}
	if len(seen) != writers {
		t.Errorf("%d lots, want %d", len(seen), writers)
	}
}

func TestPGOwnerScopeIsCheckedUnderTheLock(t *testing.T) {
	store, ctx, htx := pgStore(t), context.Background(), "PGG"
	today := pgFixture(t, store, htx)
	plantR1(t, store, htx, today)
	var notYours *NotYourPlotError
	if _, err := store.AddReading(ctx, htx, ReadingInput{PlotCode: "R1", MeasuredOn: today, LevelCm: 1, Source: "form", RecordedBySub: "u-other", RecordedByName: "n", OwnerSub: "u-other"}, today, nil); !errors.As(err, &notYours) {
		t.Errorf("another farmer's reading: %v", err)
	}
	if _, err := store.AddInput(ctx, htx, InputInput{SeasonCode: "DX2627", PlotCode: "R1", AppliedOn: today, Kind: "SEED", Product: "x", Unit: "kg", Amount: 1, OwnerSub: "u-other"}, today); !errors.As(err, &notYours) {
		t.Errorf("another farmer's input: %v", err)
	}
	if _, err := store.AddReading(ctx, htx, ReadingInput{PlotCode: "R1", MeasuredOn: today, LevelCm: 1, Source: "form", RecordedBySub: "u-farmer", RecordedByName: "n", OwnerSub: "u-farmer"}, today, nil); err != nil {
		t.Errorf("the owner's reading: %v", err)
	}
	// A plot with no household account is nobody's farmer plot.
	if err := store.SavePlot(ctx, htx, Plot{Code: "R5", Name: "x", AWDEnrolled: true, Rotation: "RICE_ONLY"}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AddReading(ctx, htx, ReadingInput{PlotCode: "R5", MeasuredOn: today, LevelCm: 1, Source: "form", OwnerSub: "u-farmer"}, today, nil); !errors.As(err, &notYours) {
		t.Errorf("a farmer on an unowned plot: %v", err)
	}
}

func TestPGRotationCheckRefusesRiceOnlyWithAPond(t *testing.T) {
	store, ctx, htx := pgStore(t), context.Background(), "PGH"
	// The store refuses it first (a message for the form) ...
	var rule *RuleError
	if err := store.SavePlot(ctx, htx, Plot{Code: "R1", Name: "x", Rotation: "RICE_ONLY", ShrimpPondCode: "A1"}); !errors.As(err, &rule) {
		t.Errorf("SavePlot: %v", err)
	}
	// ... and the table refuses it too, whatever the code path.
	_, err := store.pool.Exec(ctx, `INSERT INTO plots (htx_code, code, name, rotation, shrimp_pond_code) VALUES ($1, 'R2', 'x', 'RICE_ONLY', 'A1')`, htx)
	if err == nil {
		t.Error("the table took RICE_ONLY with a pond")
	}
	if err := store.SavePlot(ctx, htx, Plot{Code: "R3", Name: "x", Rotation: "RICE_SHRIMP", ShrimpPondCode: "A1"}); err != nil {
		t.Errorf("RICE_SHRIMP with a pond: %v", err)
	}
	got, found, err := store.Plot(ctx, htx, "R3")
	if err != nil || !found || got.Rotation != "RICE_SHRIMP" || got.ShrimpPondCode != "A1" || !got.Active {
		t.Errorf("Plot = %+v, %v, %v", got, found, err)
	}
	if list, _ := store.Plots(ctx, "OTHER"); len(list) != 0 {
		t.Errorf("plots of another cooperative = %d", len(list))
	}
}

func TestPGStoppedPlotKeepsItsSeasonOpenForInputsAndLots(t *testing.T) {
	store, ctx, htx := pgStore(t), context.Background(), "PGI"
	today := pgFixture(t, store, htx)
	plantR1(t, store, htx, today)
	if err := store.DeactivatePlot(ctx, htx, "R1"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AddInput(ctx, htx, InputInput{SeasonCode: "DX2627", PlotCode: "R1", AppliedOn: today, Kind: "FERTILIZER", Product: "NPK", Unit: "kg", Amount: 5}, today); err != nil {
		t.Errorf("input on a stopped plot: %v", err)
	}
	if _, err := store.AddLot(ctx, htx, LotInput{SeasonCode: "DX2627", PlotCode: "R1", HarvestedOn: today, WeightKg: 100}, today, nil); err != nil {
		t.Errorf("lot on a stopped plot: %v", err)
	}
	var rule *RuleError
	if _, err := store.AddReading(ctx, htx, readingOn("R1", today, 1), today, nil); !errors.As(err, &rule) {
		t.Errorf("reading on a stopped plot: %v", err)
	}
}

// The demo, the overview and the due stages through the real SQL; a rerun on a later day adds nothing and the data satisfies the CHECKs.
func TestPGSeedOverviewAndDueStages(t *testing.T) {
	store, ctx, htx := pgStore(t), context.Background(), "PGJ"
	today := vnDay(time.Now())
	counts, err := store.Seed(ctx, htx, today)
	if err != nil || counts.Line(htx) != "seed-demo PGJ: plots=4 plantings=4 readings=20 lots=1" {
		t.Fatalf("seed = %+v, %v", counts, err)
	}
	for _, day := range []string{today, addDays(today, 3)} {
		if again, err := store.Seed(ctx, htx, day); err != nil || again != (SeedCounts{}) {
			t.Errorf("rerun on %s = %+v, %v", day, again, err)
		}
	}
	if other, err := store.Seed(ctx, "PGK", today); err != nil || other.Plots != 4 {
		t.Errorf("another cooperative = %+v, %v", other, err)
	}
	o, err := store.Overview(ctx, htx, today)
	if err != nil || o.Plots != 4 || o.AWDPlots != 2 || o.AWDRead != 2 || o.KgOpen != 0 || o.StagesDue != 1 {
		t.Errorf("overview = %+v, %v", o, err)
	}
	due, err := store.DueStages(ctx, htx, today, 2, 10)
	if err != nil || len(due) != 1 || due[0].PlotCode != "R2" || due[0].Stage != "TILLERING" || due[0].PlannedOn != addDays(today, 1) {
		t.Errorf("due = %+v, %v", due, err)
	}
	if none, _ := store.DueStages(ctx, "OTHER", today, 2, 10); len(none) != 0 {
		t.Errorf("due of another cooperative = %+v", none)
	}
	// a reading for today is accepted (the seed stops at yesterday), and the closed season keeps its stages done
	if _, err := store.AddReading(ctx, htx, readingOn("R1", today, 1), today, nil); err != nil {
		t.Errorf("reading for today: %v", err)
	}
	_, _, stages, _, _ := store.Season(ctx, htx, "HT26")
	for _, s := range stages {
		if s.DoneOn == "" {
			t.Errorf("stage %s of HT26 is not done", s.Stage)
		}
	}
}

func TestPGStageReminderIsSentOncePerStage(t *testing.T) {
	store, ctx, htx := pgStore(t), context.Background(), "PGL"
	today := vnDay(time.Now())
	if _, err := store.Seed(ctx, htx, today); err != nil {
		t.Fatal(err)
	}
	if due, _ := store.DueStages(ctx, htx, today, 2, 10); len(due) != 1 {
		t.Fatalf("due = %+v", due)
	}
	if err := store.MarkStageReminded(ctx, htx, "DX2627", "R2", "TILLERING", today); err != nil {
		t.Fatal(err)
	}
	if due, _ := store.DueStages(ctx, htx, today, 2, 10); len(due) != 0 {
		t.Errorf("a reminded stage is still due: %+v", due)
	}
	moved := addDays(today, 2)
	if err := store.SaveStage(ctx, htx, "DX2627", "R2", "TILLERING", &moved, nil); err != nil {
		t.Fatal(err)
	}
	if due, _ := store.DueStages(ctx, htx, today, 2, 10); len(due) != 1 {
		t.Errorf("a moved stage is not due again: %+v", due)
	}
	// the stages card leaves a stopped plot out
	if err := store.DeactivatePlot(ctx, htx, "R2"); err != nil {
		t.Fatal(err)
	}
	if o, _ := store.Overview(ctx, htx, today); o.StagesDue != 0 {
		t.Errorf("overview = %+v", o)
	}
}

func TestPGHarvestWeightIsHalfOpenAndPerCooperative(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	for _, htx := range []string{"PGA", "PGB"} {
		plantR1(t, store, htx, pgFixture(t, store, htx))
	}
	from, to := time.Date(2026, 10, 1, 0, 0, 0, 0, time.FixedZone("+07", 7*3600)), time.Date(2027, 1, 1, 0, 0, 0, 0, time.FixedZone("+07", 7*3600))
	if kg, err := store.HarvestWeight(ctx, "PGA", from, to); err != nil || kg != nil {
		t.Fatalf("no rows = %v, %v", kg, err)
	}
	// The window of AddLot is a few days, so the rows are written straight into the table.
	for _, row := range []struct {
		htx, on string
		kg      int
	}{{"PGA", "2026-09-30", 1000}, {"PGA", "2026-10-01", 100}, {"PGA", "2026-12-31", 20}, {"PGA", "2027-01-01", 1000}, {"PGB", "2026-11-01", 7000}} {
		if _, err := store.pool.Exec(ctx, `INSERT INTO harvest_lots (htx_code, lot_code, season_code, plot_code, harvested_on, weight_kg, recorded_by_sub, recorded_by_name)
VALUES ($1, 'R1-'||$2::text, 'DX2627', 'R1', $2::date, $3, 'u1', 'An')`, row.htx, row.on, row.kg); err != nil {
			t.Fatal(err)
		}
	}
	if kg, err := store.HarvestWeight(ctx, "PGA", from, to); err != nil || kg == nil || *kg != 120 {
		t.Errorf("Q4 = %v, %v", kg, err)
	}
}
