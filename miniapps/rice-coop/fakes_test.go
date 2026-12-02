// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"sort"
	"sync"
	"testing"
	"time"
)

// fakeStore keeps everything in memory, keyed by cooperative like the real tables, and applies the same rules as PgStore (windows,
// closed seasons, one reading per plot per day, the owner scope, the hook that rolls a write back). The handler tests of the next
// tasks use it. One mutex stands for the row locks.
type fakeStore struct {
	mu        sync.Mutex
	plots     map[string]map[string]Plot
	seasons   map[string]map[string]Season
	plantings map[string][]Planting
	stages    map[string][]Stage
	inputs    map[string][]InputLog
	readings  map[string][]WaterReading
	lots      map[string][]RiceLot
	nextID    int
	reminded  map[string]string // htx/season/plot/stage -> the day the reminder was sent
	failOn    string            // a method name that fails with a plain error
}

var _ Store = (*fakeStore)(nil)

func newFakeStore() *fakeStore {
	return &fakeStore{plots: map[string]map[string]Plot{}, seasons: map[string]map[string]Season{}, plantings: map[string][]Planting{},
		stages: map[string][]Stage{}, inputs: map[string][]InputLog{}, readings: map[string][]WaterReading{}, lots: map[string][]RiceLot{}}
}

func (f *fakeStore) fail(method string) error {
	if f.failOn == method {
		return errors.New("store failure")
	}
	return nil
}

// fakeSnapshot is a copy of what a hooked write changes, restored when the hook fails (the rollback).
type fakeSnapshot struct {
	stages   map[string][]Stage
	readings map[string][]WaterReading
	lots     map[string][]RiceLot
}

func (f *fakeStore) snapshot() fakeSnapshot {
	s := fakeSnapshot{map[string][]Stage{}, map[string][]WaterReading{}, map[string][]RiceLot{}}
	for k, v := range f.stages {
		s.stages[k] = append([]Stage(nil), v...)
	}
	for k, v := range f.readings {
		s.readings[k] = append([]WaterReading(nil), v...)
	}
	for k, v := range f.lots {
		s.lots[k] = append([]RiceLot(nil), v...)
	}
	return s
}

func (f *fakeStore) restore(s fakeSnapshot) {
	f.stages, f.readings, f.lots = s.stages, s.readings, s.lots
}

func (f *fakeStore) Plots(_ context.Context, htx string) ([]Plot, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []Plot
	for _, p := range f.plots[htx] {
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Code < out[j].Code })
	return out, f.fail("Plots")
}

func (f *fakeStore) Plot(_ context.Context, htx, code string) (Plot, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	p, ok := f.plots[htx][code]
	return p, ok, f.fail("Plot")
}

func (f *fakeStore) SavePlot(_ context.Context, htx string, p Plot) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := validatePlot(p); err != nil {
		return err
	}
	if f.plots[htx] == nil {
		f.plots[htx] = map[string]Plot{}
	}
	p.Active = true
	f.plots[htx][p.Code] = p
	return f.fail("SavePlot")
}

func (f *fakeStore) DeactivatePlot(_ context.Context, htx, code string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if p, ok := f.plots[htx][code]; ok {
		p.Active = false
		f.plots[htx][code] = p
	}
	return f.fail("DeactivatePlot")
}

func (f *fakeStore) Seasons(_ context.Context, htx string) ([]Season, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []Season
	for _, s := range f.seasons[htx] {
		out = append(out, s)
	}
	sort.Slice(out, func(i, j int) bool { // newest window first, like the query
		if out[i].SowFrom != out[j].SowFrom {
			return out[i].SowFrom > out[j].SowFrom
		}
		return out[i].Code > out[j].Code
	})
	return out, f.fail("Seasons")
}

func (f *fakeStore) Season(_ context.Context, htx, code string) (Season, []Planting, []Stage, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	s, ok := f.seasons[htx][code]
	if !ok {
		return Season{}, nil, nil, false, f.fail("Season")
	}
	var plantings []Planting
	for _, p := range f.plantings[htx] {
		if p.SeasonCode == code {
			plantings = append(plantings, p)
		}
	}
	sort.Slice(plantings, func(i, j int) bool { return plantings[i].PlotCode < plantings[j].PlotCode })
	var stages []Stage
	for _, x := range f.stages[htx] {
		if x.SeasonCode == code {
			stages = append(stages, x)
		}
	}
	sort.SliceStable(stages, func(i, j int) bool {
		a, b := stages[i], stages[j]
		if a.PlotCode != b.PlotCode {
			return a.PlotCode < b.PlotCode
		}
		if a.PlannedOn != b.PlannedOn {
			return a.PlannedOn < b.PlannedOn
		}
		return a.Stage < b.Stage
	})
	return s, plantings, stages, true, f.fail("Season")
}

func (f *fakeStore) SaveSeason(_ context.Context, htx string, x Season) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := validateSeason(x); err != nil {
		return err
	}
	if f.seasons[htx] == nil {
		f.seasons[htx] = map[string]Season{}
	}
	current, exists := f.seasons[htx][x.Code]
	if !exists {
		x.Status = "OPEN"
		f.seasons[htx][x.Code] = x
		return f.fail("SaveSeason")
	}
	if current.SowFrom != x.SowFrom || current.SowTo != x.SowTo {
		for _, p := range f.plantings[htx] {
			if p.SeasonCode == x.Code {
				return &RuleError{"Vụ " + x.Code + " đã có gieo sạ, không sửa được khung xuống giống."}
			}
		}
	}
	current.Name, current.SowFrom, current.SowTo = x.Name, x.SowFrom, x.SowTo
	f.seasons[htx][x.Code] = current
	return f.fail("SaveSeason")
}

func (f *fakeStore) CloseSeason(_ context.Context, htx, code string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	s, ok := f.seasons[htx][code]
	if !ok {
		return &RuleError{"Không có vụ " + code + "."}
	}
	s.Status = "CLOSED"
	f.seasons[htx][code] = s
	return f.fail("CloseSeason")
}

// openSeason is lockSeason of the fake: the season exists and is open.
func (f *fakeStore) openSeason(htx, code string) error {
	s, ok := f.seasons[htx][code]
	if !ok {
		return &RuleError{"Không có vụ " + code + "."}
	}
	if s.Status == "CLOSED" {
		return &SeasonClosedError{Season: code}
	}
	return nil
}

// usablePlot is lockPlot of the fake.
func (f *fakeStore) usablePlot(htx, code, ownerSub string, needActive, needAWD bool) (Plot, error) {
	p, ok := f.plots[htx][code]
	switch {
	case !ok:
		return Plot{}, &RuleError{"Không có thửa ruộng " + code + "."}
	case ownerSub != "" && p.HouseholdUserID != ownerSub:
		return Plot{}, &NotYourPlotError{Plot: code}
	case needActive && !p.Active:
		return Plot{}, &RuleError{"Thửa " + code + " đã ngừng hoạt động."}
	case needAWD && !p.AWDEnrolled:
		return Plot{}, &RuleError{"Thửa " + code + " không theo dõi AWD."}
	}
	return p, nil
}

func (f *fakeStore) planted(htx, season, plot string) bool {
	for _, p := range f.plantings[htx] {
		if p.SeasonCode == season && p.PlotCode == plot {
			return true
		}
	}
	return false
}

func (f *fakeStore) AddPlanting(_ context.Context, htx string, p Planting, today, _, _ string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := validatePlanting(p); err != nil {
		return err
	}
	if err := f.openSeason(htx, p.SeasonCode); err != nil {
		return err
	}
	if _, err := f.usablePlot(htx, p.PlotCode, "", true, false); err != nil {
		return err
	}
	if f.planted(htx, p.SeasonCode, p.PlotCode) {
		return &RuleError{"Thửa " + p.PlotCode + " đã gieo sạ trong vụ " + p.SeasonCode + "."}
	}
	f.plantings[htx] = append(f.plantings[htx], p)
	for _, d := range stageDates(p.SowedOn, p.DurationDays) {
		x := Stage{SeasonCode: p.SeasonCode, PlotCode: p.PlotCode, Stage: d.Stage, PlannedOn: d.PlannedOn}
		if d.Stage == "SOWING" && p.SowedOn <= today { // the sowing that is recorded has been done
			x.DoneOn = p.SowedOn
		}
		f.stages[htx] = append(f.stages[htx], x)
	}
	return f.fail("AddPlanting")
}

func (f *fakeStore) SaveStage(_ context.Context, htx, season, plot, stage string, plannedOn, doneOn *string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if plannedOn != nil && !validDate(*plannedOn) {
		return &RuleError{"Ngày dự kiến không hợp lệ."}
	}
	if doneOn != nil && *doneOn != "" && !validDate(*doneOn) {
		return &RuleError{"Ngày làm không hợp lệ."}
	}
	for i, x := range f.stages[htx] {
		if x.SeasonCode == season && x.PlotCode == plot && x.Stage == stage {
			if plannedOn != nil {
				x.PlannedOn = *plannedOn
				delete(f.reminded, htx+"/"+season+"/"+plot+"/"+stage)
			}
			if doneOn != nil {
				x.DoneOn = *doneOn
			}
			f.stages[htx][i] = x
			return f.fail("SaveStage")
		}
	}
	return &RuleError{"Không có mốc " + stage + " của thửa " + plot + " trong vụ " + season + "."}
}

func (f *fakeStore) newID() string {
	f.nextID++
	return "00000000-0000-4000-8000-" + padID(f.nextID)
}

func padID(n int) string {
	digits := "000000000000"
	s := ""
	for ; n > 0; n /= 10 {
		s = string(rune('0'+n%10)) + s
	}
	return digits[:12-len(s)] + s
}

func (f *fakeStore) AddInput(_ context.Context, htx string, in InputInput, today string) (InputLog, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !inWindow(in.AppliedOn, today, inputBackDays) {
		return InputLog{}, &WindowError{"applied_on", addDays(today, -inputBackDays), today}
	}
	if err := validateInput(in); err != nil {
		return InputLog{}, err
	}
	if err := f.openSeason(htx, in.SeasonCode); err != nil {
		return InputLog{}, err
	}
	if _, err := f.usablePlot(htx, in.PlotCode, in.OwnerSub, false, false); err != nil {
		return InputLog{}, err
	}
	if !f.planted(htx, in.SeasonCode, in.PlotCode) {
		return InputLog{}, &RuleError{"Thửa " + in.PlotCode + " chưa gieo sạ trong vụ " + in.SeasonCode + "."}
	}
	x := InputLog{ID: f.newID(), SeasonCode: in.SeasonCode, PlotCode: in.PlotCode, AppliedOn: in.AppliedOn, Kind: in.Kind, Product: in.Product,
		Unit: in.Unit, Amount: in.Amount, RecordedBySub: in.RecordedBySub, RecordedByName: in.RecordedByName}
	f.inputs[htx] = append(f.inputs[htx], x)
	return x, f.fail("AddInput")
}

func (f *fakeStore) Inputs(_ context.Context, htx, plot string, limit int) ([]InputLog, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []InputLog
	for i := len(f.inputs[htx]) - 1; i >= 0; i-- { // newest first
		if x := f.inputs[htx][i]; plot == "" || x.PlotCode == plot {
			out = append(out, x)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].AppliedOn > out[j].AppliedOn })
	if len(out) > limit {
		out = out[:limit]
	}
	return out, f.fail("Inputs")
}

// hooked runs the hook after the writes of fn and undoes them when it fails, like the transaction does.
func (f *fakeStore) hooked(ctx context.Context, hook TxHook, fn func() (TxResult, error)) error {
	snap := f.snapshot()
	written, err := fn()
	if err == nil {
		err = runHook(ctx, hook, written)
	}
	if err != nil {
		f.restore(snap)
	}
	return err
}

func (f *fakeStore) AddReading(ctx context.Context, htx string, in ReadingInput, today string, hook TxHook) (WaterReading, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !inWindow(in.MeasuredOn, today, measureBackDays) {
		return WaterReading{}, &WindowError{"measured_on", addDays(today, -measureBackDays), today}
	}
	if err := validateReading(in); err != nil {
		return WaterReading{}, err
	}
	var out WaterReading
	err := f.hooked(ctx, hook, func() (TxResult, error) {
		if _, err := f.usablePlot(htx, in.PlotCode, in.OwnerSub, true, true); err != nil {
			return TxResult{}, err
		}
		for _, r := range f.readings[htx] {
			if r.PlotCode == in.PlotCode && r.MeasuredOn == in.MeasuredOn {
				return TxResult{}, &DuplicateReadingError{Plot: in.PlotCode, Day: in.MeasuredOn}
			}
		}
		out = WaterReading{ID: f.newID(), PlotCode: in.PlotCode, MeasuredOn: in.MeasuredOn, LevelCm: in.LevelCm, PhotoKey: in.PhotoKey, Source: in.Source,
			RecordedBySub: in.RecordedBySub, RecordedByName: in.RecordedByName, ApprovedBySub: in.ApprovedBySub}
		f.readings[htx] = append(f.readings[htx], out)
		return TxResult{Reading: &out}, f.fail("AddReading")
	})
	if err != nil {
		return WaterReading{}, err
	}
	return out, nil
}

// Readings keeps the readings of the last days Vietnam days counted from today (the same window as the SQL), newest day first.
func (f *fakeStore) Readings(_ context.Context, htx, plot string, days int, today string) ([]WaterReading, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []WaterReading
	for _, r := range f.readings[htx] {
		if (plot == "" || r.PlotCode == plot) && r.MeasuredOn > addDays(today, -days) && r.MeasuredOn <= today {
			out = append(out, r)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].MeasuredOn > out[j].MeasuredOn })
	return out, f.fail("Readings")
}

func (f *fakeStore) Reading(_ context.Context, htx, id string) (WaterReading, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, r := range f.readings[htx] {
		if r.ID == id {
			return r, true, f.fail("Reading")
		}
	}
	return WaterReading{}, false, f.fail("Reading")
}

func (f *fakeStore) PlotAWD(_ context.Context, htx, plot, day string) (PlotVerdict, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	p, ok := f.plots[htx][plot]
	if !ok {
		return PlotVerdict{}, f.fail("PlotAWD")
	}
	v := PlotVerdict{Known: true, Active: p.Active, AWD: p.AWDEnrolled}
	for _, r := range f.readings[htx] {
		if r.PlotCode == plot && r.MeasuredOn == day {
			v.HasReading = true
		}
	}
	return v, f.fail("PlotAWD")
}

func (f *fakeStore) AddLot(ctx context.Context, htx string, in LotInput, today string, hook TxHook) (RiceLot, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !inWindow(in.HarvestedOn, today, harvestBackDays) {
		return RiceLot{}, &WindowError{"harvested_on", addDays(today, -harvestBackDays), today}
	}
	if err := validateLot(in); err != nil {
		return RiceLot{}, err
	}
	var out RiceLot
	err := f.hooked(ctx, hook, func() (TxResult, error) {
		if err := f.openSeason(htx, in.SeasonCode); err != nil {
			return TxResult{}, err
		}
		plot, err := f.usablePlot(htx, in.PlotCode, "", false, false)
		if err != nil {
			return TxResult{}, err
		}
		if !f.planted(htx, in.SeasonCode, in.PlotCode) {
			return TxResult{}, &RuleError{"Thửa " + in.PlotCode + " chưa gieo sạ trong vụ " + in.SeasonCode + "."}
		}
		n := 1 // the real store takes max + 1; with no gaps that is the first free number
		for f.lotExists(htx, lotCode(in.PlotCode, in.HarvestedOn, n)) {
			n++
		}
		out = RiceLot{Code: lotCode(in.PlotCode, in.HarvestedOn, n), SeasonCode: in.SeasonCode, PlotCode: in.PlotCode, HarvestedOn: in.HarvestedOn,
			WeightKg: in.WeightKg, MoisturePct: in.MoisturePct, RecordedBySub: in.RecordedBySub, RecordedByName: in.RecordedByName}
		f.lots[htx] = append(f.lots[htx], out)
		for i, x := range f.stages[htx] {
			if x.SeasonCode == in.SeasonCode && x.PlotCode == in.PlotCode && x.Stage == "HARVEST" && x.DoneOn == "" {
				f.stages[htx][i].DoneOn = in.HarvestedOn
			}
		}
		return TxResult{Lot: &out, HouseholdID: plot.HouseholdID}, f.fail("AddLot")
	})
	if err != nil {
		return RiceLot{}, err
	}
	return out, nil
}

func (f *fakeStore) lotExists(htx, code string) bool {
	for _, l := range f.lots[htx] {
		if l.Code == code {
			return true
		}
	}
	return false
}

func (f *fakeStore) Lots(_ context.Context, htx string, limit int) ([]RiceLot, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := append([]RiceLot(nil), f.lots[htx]...)
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].HarvestedOn != out[j].HarvestedOn {
			return out[i].HarvestedOn > out[j].HarvestedOn
		}
		return out[i].Code > out[j].Code
	})
	if len(out) > limit {
		out = out[:limit]
	}
	return out, f.fail("Lots")
}

// The fake must behave like the real store on the rules the handlers rely on: the same scenarios as the Postgres tests, in memory.
func TestFakeStoreFollowsTheRulesOfTheRealStore(t *testing.T) {
	f, ctx, htx, today := newFakeStore(), context.Background(), "MX", "2026-12-01"
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(f.SavePlot(ctx, htx, Plot{Code: "R1", Name: "Ruộng 1", HouseholdID: "hh-1", HouseholdUserID: "u-farmer", AWDEnrolled: true, Rotation: "RICE_ONLY"}))
	must(f.SaveSeason(ctx, htx, Season{Code: "DX2627", Name: "Đông Xuân", SowFrom: "2026-11-01", SowTo: "2026-12-15"}))
	must(f.AddPlanting(ctx, htx, Planting{SeasonCode: "DX2627", PlotCode: "R1", Variety: "ST25", DurationDays: 95, SowedOn: "2026-11-21"}, "2026-12-01", "o1", "n"))
	if _, _, stages, _, _ := f.Season(ctx, htx, "DX2627"); len(stages) != 6 {
		t.Fatalf("stages = %d", len(stages))
	}
	var rule *RuleError
	if err := f.AddPlanting(ctx, htx, Planting{SeasonCode: "DX2627", PlotCode: "R1", Variety: "ST25", DurationDays: 95, SowedOn: "2026-11-21"}, "2026-12-01", "o1", "n"); !errors.As(err, &rule) {
		t.Errorf("a second planting: %v", err)
	}
	if err := f.SaveSeason(ctx, htx, Season{Code: "DX2627", Name: "x", SowFrom: "2026-10-01", SowTo: "2026-12-15"}); !errors.As(err, &rule) {
		t.Errorf("window change with plantings: %v", err)
	}
	reading := ReadingInput{PlotCode: "R1", MeasuredOn: today, LevelCm: -12, Source: "form", RecordedBySub: "u1", RecordedByName: "An"}
	if _, err := f.AddReading(ctx, htx, reading, today, nil); err != nil {
		t.Fatal(err)
	}
	var dup *DuplicateReadingError
	if _, err := f.AddReading(ctx, htx, reading, today, nil); !errors.As(err, &dup) {
		t.Errorf("a second reading: %v", err)
	}
	var notYours *NotYourPlotError
	other := reading
	other.MeasuredOn, other.OwnerSub = "2026-11-30", "u-other"
	if _, err := f.AddReading(ctx, htx, other, today, nil); !errors.As(err, &notYours) {
		t.Errorf("another farmer: %v", err)
	}
	// A failing hook leaves nothing behind.
	boom := func(context.Context, TxResult) error { return errors.New("core down") }
	var refused *CoreNotAccepted
	lot := LotInput{SeasonCode: "DX2627", PlotCode: "R1", HarvestedOn: today, WeightKg: 100, RecordedBySub: "o1", RecordedByName: "n"}
	if _, err := f.AddLot(ctx, htx, lot, today, boom); !errors.As(err, &refused) {
		t.Fatalf("lot with a failing hook: %v", err)
	}
	if lots, _ := f.Lots(ctx, htx, 10); len(lots) != 0 {
		t.Errorf("a lot survived the rollback")
	}
	first, err := f.AddLot(ctx, htx, lot, today, nil)
	second, err2 := f.AddLot(ctx, htx, lot, today, nil)
	if err != nil || err2 != nil || first.Code != "R1-261201-1" || second.Code != "R1-261201-2" {
		t.Errorf("lot codes = %q, %q, %v, %v", first.Code, second.Code, err, err2)
	}
	if _, _, stages, _, _ := f.Season(ctx, htx, "DX2627"); stages[len(stages)-1].Stage != "HARVEST" || stages[len(stages)-1].DoneOn != today {
		t.Errorf("HARVEST not marked: %+v", stages)
	}
	// A closed season refuses a lot and an input, and takes a reading.
	must(f.CloseSeason(ctx, htx, "DX2627"))
	var closed *SeasonClosedError
	if _, err := f.AddLot(ctx, htx, lot, today, nil); !errors.As(err, &closed) {
		t.Errorf("lot in a closed season: %v", err)
	}
	if _, err := f.AddInput(ctx, htx, InputInput{SeasonCode: "DX2627", PlotCode: "R1", AppliedOn: today, Kind: "SEED", Product: "x", Unit: "kg", Amount: 1}, today); !errors.As(err, &closed) {
		t.Errorf("input in a closed season: %v", err)
	}
	reading.MeasuredOn = "2026-11-30"
	if _, err := f.AddReading(ctx, htx, reading, today, nil); err != nil {
		t.Errorf("reading in a closed season: %v", err)
	}
	if list, _ := f.Readings(ctx, htx, "R1", 3, today); len(list) != 2 { // today and 2026-11-30; the window is 3 Vietnam days
		t.Errorf("Readings window = %d", len(list))
	}
	if list, _ := f.Readings(ctx, htx, "R1", 1, today); len(list) != 1 {
		t.Errorf("Readings window of one day = %d", len(list))
	}
	if v, _ := f.PlotAWD(ctx, htx, "R1", today); !v.Known || !v.HasReading {
		t.Errorf("verdict = %+v", v)
	}
}

// A plot stopped mid-season still takes the inputs and the harvest of its planting (the crop is in the field), but no AWD reading and no new planting.
func TestFakeStoreStoppedPlotKeepsItsSeasonOpenForInputsAndLots(t *testing.T) {
	f, ctx, htx, today := newFakeStore(), context.Background(), "MX", "2026-12-01"
	for _, err := range []error{
		f.SavePlot(ctx, htx, Plot{Code: "R1", Name: "Ruộng 1", AWDEnrolled: true, Rotation: "RICE_ONLY"}),
		f.SavePlot(ctx, htx, Plot{Code: "R2", Name: "Ruộng 2", Rotation: "RICE_ONLY"}),
		f.SaveSeason(ctx, htx, Season{Code: "DX2627", Name: "Đông Xuân", SowFrom: "2026-11-01", SowTo: "2026-12-15"}),
		f.AddPlanting(ctx, htx, Planting{SeasonCode: "DX2627", PlotCode: "R1", Variety: "ST25", DurationDays: 95, SowedOn: "2026-11-21"}, "2026-12-01", "o1", "n"),
		f.DeactivatePlot(ctx, htx, "R1"),
	} {
		if err != nil {
			t.Fatal(err)
		}
	}
	if _, err := f.AddInput(ctx, htx, InputInput{SeasonCode: "DX2627", PlotCode: "R1", AppliedOn: today, Kind: "FERTILIZER", Product: "NPK", Unit: "kg", Amount: 5}, today); err != nil {
		t.Errorf("input on a stopped plot: %v", err)
	}
	if _, err := f.AddLot(ctx, htx, LotInput{SeasonCode: "DX2627", PlotCode: "R1", HarvestedOn: today, WeightKg: 100}, today, nil); err != nil {
		t.Errorf("lot on a stopped plot: %v", err)
	}
	var rule *RuleError
	if _, err := f.AddReading(ctx, htx, ReadingInput{PlotCode: "R1", MeasuredOn: today, LevelCm: 1, Source: "form"}, today, nil); !errors.As(err, &rule) {
		t.Errorf("reading on a stopped plot: %v", err)
	}
	if err := f.DeactivatePlot(ctx, htx, "R2"); err != nil {
		t.Fatal(err)
	}
	if err := f.AddPlanting(ctx, htx, Planting{SeasonCode: "DX2627", PlotCode: "R2", Variety: "ST25", DurationDays: 95, SowedOn: "2026-11-21"}, "2026-12-01", "o1", "n"); !errors.As(err, &rule) {
		t.Errorf("planting on a stopped plot: %v", err)
	}
}

func (f *fakeStore) Overview(_ context.Context, htx, today string) (Overview, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var o Overview
	awd := map[string]bool{}
	for code, p := range f.plots[htx] {
		if p.Active {
			o.Plots++
			if p.AWDEnrolled {
				o.AWDPlots++
				awd[code] = true
			}
		}
	}
	read := map[string]bool{}
	for _, r := range f.readings[htx] {
		if awd[r.PlotCode] && r.MeasuredOn > addDays(today, -7) && r.MeasuredOn <= today {
			read[r.PlotCode] = true
		}
	}
	o.AWDRead = len(read)
	for _, x := range f.stages[htx] {
		if x.DoneOn == "" && x.Stage != "SOWING" && f.plots[htx][x.PlotCode].Active && f.seasons[htx][x.SeasonCode].Status == "OPEN" && x.PlannedOn >= today && x.PlannedOn <= addDays(today, 6) {
			o.StagesDue++
		}
	}
	for _, l := range f.lots[htx] {
		if f.seasons[htx][l.SeasonCode].Status == "OPEN" {
			o.KgOpen += l.WeightKg
		}
	}
	return o, f.fail("Overview")
}

func (f *fakeStore) DueStages(_ context.Context, htx, today string, withinDays, limit int) ([]Stage, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var live []Stage
	for _, x := range f.stages[htx] {
		if x.Stage != "SOWING" && f.seasons[htx][x.SeasonCode].Status == "OPEN" && f.plots[htx][x.PlotCode].Active && f.reminded[htx+"/"+x.SeasonCode+"/"+x.PlotCode+"/"+x.Stage] == "" {
			live = append(live, x)
		}
	}
	out := dueStages(live, today, withinDays)
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.PlannedOn != b.PlannedOn {
			return a.PlannedOn < b.PlannedOn
		}
		if a.PlotCode != b.PlotCode {
			return a.PlotCode < b.PlotCode
		}
		return a.Stage < b.Stage
	})
	if len(out) > limit {
		out = out[:limit]
	}
	return out, f.fail("DueStages")
}

func (f *fakeStore) MarkStageReminded(_ context.Context, htx, season, plot, stage, day string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.reminded == nil {
		f.reminded = map[string]string{}
	}
	f.reminded[htx+"/"+season+"/"+plot+"/"+stage] = day
	return f.fail("MarkStageReminded")
}

func (f *fakeStore) Seed(_ context.Context, htx, today string) (SeedCounts, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var counts SeedCounts
	if len(f.plots[htx]) > 0 {
		return counts, nil
	}
	plan := demoPlan(today)
	f.plots[htx], f.seasons[htx] = map[string]Plot{}, map[string]Season{}
	for _, p := range plan.Plots {
		p.Active = true
		f.plots[htx][p.Code] = p
		counts.Plots++
	}
	for _, x := range plan.Seasons {
		x.Status = "OPEN"
		f.seasons[htx][x.Code] = x
	}
	done := map[string]bool{}
	for _, p := range plan.DoneAll {
		done[p.SeasonCode+"/"+p.PlotCode] = true
	}
	for _, p := range plan.Plantings {
		f.plantings[htx] = append(f.plantings[htx], p)
		for _, d := range stageDates(p.SowedOn, p.DurationDays) {
			x := Stage{SeasonCode: p.SeasonCode, PlotCode: p.PlotCode, Stage: d.Stage, PlannedOn: d.PlannedOn}
			if done[p.SeasonCode+"/"+p.PlotCode] || (d.Stage == "SOWING" && p.SowedOn <= today) {
				x.DoneOn = d.PlannedOn
			}
			f.stages[htx] = append(f.stages[htx], x)
		}
		counts.Plantings++
	}
	for _, r := range plan.Readings {
		f.readings[htx] = append(f.readings[htx], WaterReading{ID: f.newID(), PlotCode: r.PlotCode, MeasuredOn: r.MeasuredOn, LevelCm: r.LevelCm, Source: "form", RecordedBySub: "seed-demo", RecordedByName: "Dữ liệu mẫu"})
		counts.Readings++
	}
	for _, in := range plan.Inputs {
		f.inputs[htx] = append(f.inputs[htx], InputLog{ID: f.newID(), SeasonCode: in.SeasonCode, PlotCode: in.PlotCode, AppliedOn: in.AppliedOn, Kind: in.Kind, Product: in.Product,
			Unit: in.Unit, Amount: in.Amount, RecordedBySub: in.RecordedBySub, RecordedByName: in.RecordedByName})
	}
	for _, l := range plan.Lots {
		f.lots[htx] = append(f.lots[htx], l)
		counts.Lots++
	}
	closed := f.seasons[htx]["HT26"]
	closed.Status = "CLOSED"
	f.seasons[htx]["HT26"] = closed
	return counts, nil
}

func (f *fakeStore) HarvestWeight(_ context.Context, htx string, from, to time.Time) (*float64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var kg *float64
	for _, l := range f.lots[htx] {
		if l.HarvestedOn >= from.Format(dateFormat) && l.HarvestedOn < to.Format(dateFormat) {
			if kg == nil {
				kg = new(float64)
			}
			*kg += float64(l.WeightKg)
		}
	}
	return kg, nil
}
