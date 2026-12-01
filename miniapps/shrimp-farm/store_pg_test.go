// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"net/url"
	"os"
	"strconv"
	"sync"
	"testing"
	"time"
)

// Runs the pgx store against a throwaway PostgreSQL that already has the schema app_shrimp_farm with
// migrations/001_init.sql applied, and only when SHRIMP_TEST_DB_URL is set (CI and the normal run have no database):
//
//	SHRIMP_TEST_DB_URL=postgresql://user:password@127.0.0.1:5432/db go test -run PG ./...
//
// It writes rows for the cooperatives "PGA" and "PGB" and never cleans up, so use a database you throw away.
func pgStore(t *testing.T) *PgStore {
	t.Helper()
	raw := os.Getenv("SHRIMP_TEST_DB_URL")
	if raw == "" {
		t.Skip("SHRIMP_TEST_DB_URL is not set")
	}
	parsed, err := url.Parse(raw)
	if err != nil || (parsed.Hostname() != "127.0.0.1" && parsed.Hostname() != "localhost") {
		t.Fatal("SHRIMP_TEST_DB_URL must point at 127.0.0.1 or localhost: this test writes rows")
	}
	store, err := NewPgStore(context.Background(), raw, dbSchema)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(store.Close)
	return store
}

func TestPGPondsFeedingsAndHarvests(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	suffix := time.Now().Format("150405")
	a, b := "PGA"+suffix, "PGB"+suffix
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}

	check(store.SavePond(ctx, a, Pond{Code: "A1", Name: "Ao 1", AreaM2: 1200}))
	check(store.SavePond(ctx, a, Pond{Code: "A1", Name: "Ao 1 sửa", AreaM2: 1300}))
	check(store.SavePond(ctx, b, Pond{Code: "A1", Name: "Ao của HTX khác", AreaM2: 1}))
	if p, ok, err := store.GetPond(ctx, a, "A1"); err != nil || !ok || p.Name != "Ao 1 sửa" || p.AreaM2 != 1300 || !p.Active {
		t.Fatalf("pond = %+v, %v, %v", p, ok, err)
	}
	if ponds, err := store.ListPonds(ctx, a); err != nil || len(ponds) != 1 {
		t.Fatalf("ponds = %+v, %v", ponds, err)
	}
	check(store.DeactivatePond(ctx, a, "A1"))
	if p, _, _ := store.GetPond(ctx, a, "A1"); p.Active {
		t.Error("the pond is still active")
	}
	if p, _, _ := store.GetPond(ctx, b, "A1"); !p.Active {
		t.Error("the other cooperative's pond was stopped")
	}
	check(store.SavePond(ctx, a, Pond{Code: "A1", Name: "Ao 1", AreaM2: 1200})) // saving brings a stopped pond back

	written := time.Date(2026, 11, 30, 3, 0, 0, 0, time.UTC)
	for _, fedOn := range []time.Time{day(2026, 11, 28), day(2026, 11, 29), day(2026, 10, 1)} {
		check(store.AddFeeding(ctx, a, Feeding{PondCode: "A1", FedOn: fedOn, Feed: "Cám", AmountKg: 10, RecordedBySub: "u1", RecordedByName: "N", CreatedAt: written}))
	}
	lines, err := store.ListFeedings(ctx, a, "", 10)
	if err != nil || len(lines) != 3 || lines[0].FedOn != day(2026, 11, 29) || lines[0].CorrectsID != "" {
		t.Fatalf("feedings = %+v, %v", lines, err)
	}
	if other, _ := store.ListFeedings(ctx, b, "", 10); len(other) != 0 {
		t.Errorf("the other cooperative sees %d feedings", len(other))
	}
	first := lines[0]
	check(store.AddFeeding(ctx, a, Feeding{PondCode: "A1", FedOn: first.FedOn, Feed: "Cám đúng", AmountKg: 7, RecordedBySub: "u1", RecordedByName: "N", CreatedAt: written, CorrectsID: first.ID, Note: "Cân lại"}))
	trace, err := store.LotFeedings(ctx, a, "A1", day(2026, 11, 1), day(2026, 11, 30))
	if err != nil || len(trace) != 2 { // 28 Nov, and the correction of 29 Nov; the corrected line and 1 Oct are left out
		t.Fatalf("trace feedings = %+v, %v", trace, err)
	}
	// A line is corrected once: the unique index refuses a second correction of the same line.
	if err := store.AddFeeding(ctx, a, Feeding{PondCode: "A1", FedOn: first.FedOn, Feed: "Lại", AmountKg: 3, RecordedBySub: "u2", RecordedByName: "M", CreatedAt: written, CorrectsID: first.ID}); !errors.Is(err, errAlreadyCorrected) {
		t.Fatalf("a second correction: err = %v, want errAlreadyCorrected", err)
	}
	if ok, err := store.UpdateFeeding(ctx, a, Feeding{ID: first.ID, FedOn: first.FedOn, Feed: "Cám 2", AmountKg: 11}); err != nil || !ok {
		t.Fatalf("update = %v, %v", ok, err)
	}
	if ok, _ := store.UpdateFeeding(ctx, b, Feeding{ID: first.ID, FedOn: first.FedOn, Feed: "x", AmountKg: 1}); ok {
		t.Error("another cooperative updated the line")
	}
	if got, ok, _ := store.GetFeeding(ctx, a, first.ID); !ok || got.Feed != "Cám 2" || !got.Corrected {
		t.Errorf("feeding = %+v, %v", got, ok)
	}
	if _, ok, _ := store.GetFeeding(ctx, b, first.ID); ok {
		t.Error("another cooperative reads the line")
	}

	// A lot is saved only when record succeeds: after a failure nothing is left and the number is free again.
	boom := errors.New("audit failed")
	if _, err := store.CreateHarvest(ctx, a, Harvest{PondCode: "A1", HarvestedOn: day(2026, 9, 15), WeightKg: 1, SizePerKg: 1}, func(Harvest) error { return boom }); !errors.Is(err, boom) {
		t.Fatalf("err = %v, want the error of record", err)
	}
	if _, ok, _ := store.GetHarvest(ctx, a, a+"-20260915-1"); ok {
		t.Fatal("a lot was kept although record failed")
	}
	kept, err := store.CreateHarvest(ctx, a, Harvest{PondCode: "A1", HarvestedOn: day(2026, 9, 15), WeightKg: 1, SizePerKg: 1}, func(Harvest) error { return nil })
	if err != nil || kept.LotCode != a+"-20260915-1" {
		t.Fatalf("lot = %+v, %v", kept, err)
	}

	// Five lots of one day created at once get five different numbers.
	var wait sync.WaitGroup
	codes := make(chan string, 5)
	for i := 0; i < 5; i++ {
		wait.Add(1)
		go func() {
			defer wait.Done()
			lot, err := store.CreateHarvest(ctx, a, Harvest{PondCode: "A1", HarvestedOn: day(2026, 11, 30), WeightKg: 100, SizePerKg: 50}, func(Harvest) error { return nil })
			if err != nil {
				t.Error(err)
				return
			}
			codes <- lot.LotCode
		}()
	}
	wait.Wait()
	close(codes)
	seen := map[string]bool{}
	for code := range codes {
		seen[code] = true
	}
	if len(seen) != 5 {
		t.Errorf("lot codes = %v", seen)
	}
	if lot, ok, err := store.GetHarvest(ctx, a, a+"-20261130-1"); err != nil || !ok || lot.WeightKg != 100 || lot.SizePerKg != 50 || lot.HarvestedOn != day(2026, 11, 30) {
		t.Errorf("lot = %+v, %v, %v", lot, ok, err)
	}
	if _, ok, _ := store.GetHarvest(ctx, b, a+"-20261130-1"); ok {
		t.Error("another cooperative reads the lot")
	}
	if lots, kg, err := store.HarvestTotals(ctx, a, day(2026, 11, 1), day(2026, 12, 1)); err != nil || lots != 5 || kg != 500 {
		t.Errorf("totals = %d, %v, %v", lots, kg, err)
	}
	if has, err := store.HasData(ctx, a); err != nil || !has {
		t.Errorf("HasData = %v, %v", has, err)
	}
	if has, _ := store.HasData(ctx, "PGZ"+suffix); has {
		t.Error("an unknown cooperative has data")
	}
}

func TestPGCanalsAndPlans(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	suffix := time.Now().Format("150405.000")
	a, b := "PCA"+suffix[:6]+suffix[7:], "PCB"+suffix[:6]+suffix[7:]
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check(store.SaveCanal(ctx, a, CanalRoute{Code: "K1", Name: "Kênh 1", TideZone: "Triều", IntakeStatus: IntakeOpen}))
	check(store.SaveCanal(ctx, a, CanalRoute{Code: "K1", Name: "Kênh 1 sửa", IntakeStatus: IntakeAdvisory}))
	check(store.SaveCanal(ctx, a, CanalRoute{Code: "K2", Name: "Kênh 2", IntakeStatus: IntakeOpen}))
	if c, ok, err := store.GetCanal(ctx, a, "K1"); err != nil || !ok || c.Name != "Kênh 1 sửa" || c.IntakeStatus != IntakeAdvisory || c.TideZone != "" {
		t.Fatalf("canal = %+v, %v, %v", c, ok, err)
	}
	if _, ok, _ := store.GetCanal(ctx, b, "K1"); ok {
		t.Error("another cooperative reads the canal")
	}
	if err := store.SaveCanal(ctx, a, CanalRoute{Code: "K3", Name: "x", IntakeStatus: "CLOSED"}); err == nil {
		t.Error("the CHECK on water_intake_status let CLOSED in")
	}
	// A pond of another cooperative cannot name this cooperative's canal (the composite foreign key).
	if err := store.SavePond(ctx, b, Pond{Code: "A1", Name: "x", CanalCode: "K1"}); err == nil {
		t.Error("a pond took the canal of another cooperative")
	}

	check(store.SavePond(ctx, a, Pond{Code: "A1", Name: "Ao 1", CanalCode: "K1", HouseholdID: "hh1", RegNo: "R1", VietGAP: true}))
	check(store.SavePond(ctx, a, Pond{Code: "A2", Name: "Ao 2", CanalCode: "K1", FarmingMode: ModeExtensive}))
	check(store.SavePond(ctx, a, Pond{Code: "B1", Name: "Ao 3", CanalCode: "K2"}))
	check(store.SavePond(ctx, a, Pond{Code: "C1", Name: "Ao 4"}))
	p, _, err := store.GetPond(ctx, a, "A1")
	if err != nil || p.CanalCode != "K1" || p.HouseholdID != "hh1" || p.FarmingMode != ModeIntensive || p.RegNo != "R1" || !p.VietGAP || p.DiseaseLock || p.WithdrawalUntil != nil {
		t.Fatalf("pond = %+v, %v", p, err)
	}
	check(store.SavePond(ctx, a, Pond{Code: "A1", Name: "Ao 1", CanalCode: "", FarmingMode: ModeIntensive}))
	if p, _, _ := store.GetPond(ctx, a, "A1"); p.CanalCode != "" || p.HouseholdID != "" {
		t.Errorf("empty strings did not become NULL: %+v", p)
	}
	check(store.SavePond(ctx, a, Pond{Code: "A1", Name: "Ao 1", CanalCode: "K1"}))

	plan := func(pond string, from, to time.Time) CropPlan {
		return CropPlan{PondCode: pond, SeasonCode: "2027-V1", IntakeFrom: from, IntakeTo: to, StockOn: to.AddDate(0, 0, 5), SeedQuantity: 100000, CreatedBySub: "u1", CreatedByName: "N"}
	}
	id, clash, err := store.CreatePlan(ctx, a, plan("A1", day(2026, 12, 10), day(2026, 12, 14)))
	if err != nil || clash != nil || id == "" {
		t.Fatalf("first plan = %q, %+v, %v", id, clash, err)
	}
	_, clash, err = store.CreatePlan(ctx, a, plan("A2", day(2026, 12, 14), day(2026, 12, 16)))
	if err != nil || clash == nil || clash.PondCode != "A1" || !clash.IntakeFrom.Equal(day(2026, 12, 10)) || !clash.IntakeTo.Equal(day(2026, 12, 14)) {
		t.Fatalf("clash = %+v, %v", clash, err)
	}
	if _, clash, err = store.CreatePlan(ctx, a, plan("A2", day(2026, 12, 15), day(2026, 12, 16))); err != nil || clash != nil {
		t.Fatalf("next window: %+v, %v", clash, err)
	}
	if _, clash, err = store.CreatePlan(ctx, a, plan("B1", day(2026, 12, 10), day(2026, 12, 14))); err != nil || clash != nil {
		t.Fatalf("other canal: %+v, %v", clash, err)
	}
	if _, _, err = store.CreatePlan(ctx, a, plan("C1", day(2026, 12, 20), day(2026, 12, 21))); !errors.Is(err, errNoCanal) {
		t.Fatalf("no canal: err = %v", err)
	}
	if _, _, err = store.CreatePlan(ctx, b, plan("A1", day(2026, 12, 20), day(2026, 12, 21))); !errors.Is(err, errNoCanal) {
		t.Fatalf("another cooperative's pond: err = %v", err)
	}

	// Ten plans for the same days on one canal saved at once: the canal lock lets exactly one through.
	check(store.SaveCanal(ctx, a, CanalRoute{Code: "K9", Name: "Kênh đua", IntakeStatus: IntakeOpen}))
	for i := 0; i < 10; i++ {
		check(store.SavePond(ctx, a, Pond{Code: "R" + strconv.Itoa(i), Name: "Ao đua", CanalCode: "K9"}))
	}
	var wait sync.WaitGroup
	var mu sync.Mutex
	saved := 0
	for i := 0; i < 10; i++ {
		wait.Add(1)
		go func() {
			defer wait.Done()
			_, clash, err := store.CreatePlan(ctx, a, plan("R"+strconv.Itoa(i), day(2027, 1, 5), day(2027, 1, 7)))
			if err != nil {
				t.Error(err)
				return
			}
			if clash == nil {
				mu.Lock()
				saved++
				mu.Unlock()
			}
		}()
	}
	wait.Wait()
	if saved != 1 {
		t.Errorf("%d racing plans were saved on one canal, want 1", saved)
	}

	plans, err := store.ListPlans(ctx, a, "", 50)
	if err != nil || len(plans) != 4 || plans[0].PondCode == "" || plans[0].CanalCode == "" {
		t.Fatalf("plans = %+v, %v", plans, err)
	}
	if only, _ := store.ListPlans(ctx, a, "2099-X", 50); len(only) != 0 {
		t.Errorf("season filter: %+v", only)
	}
	if other, _ := store.ListPlans(ctx, b, "", 50); len(other) != 0 {
		t.Errorf("another cooperative sees %d plans", len(other))
	}
	if n, err := store.OpenPlans(ctx, a, "A1", day(2026, 12, 14)); err != nil || n != 1 {
		t.Errorf("open plans = %d, %v", n, err)
	}
	if n, _ := store.OpenPlans(ctx, a, "A1", day(2026, 12, 15)); n != 0 {
		t.Errorf("a plan whose intake has ended is still open: %d", n)
	}
	demands, err := store.SeasonDemands(ctx, a)
	if err != nil || len(demands) != 1 || demands[0].Ponds != 4 || demands[0].SeedQuantity != 400000 || !demands[0].FirstStockOn.Equal(day(2026, 12, 19)) {
		t.Errorf("demands = %+v, %v", demands, err)
	}
	if ok, err := store.CancelPlan(ctx, b, id); err != nil || ok {
		t.Errorf("another cooperative cancelled the plan: %v, %v", ok, err)
	}
	if ok, err := store.CancelPlan(ctx, a, id); err != nil || !ok {
		t.Errorf("cancel = %v, %v", ok, err)
	}
	if ok, _ := store.CancelPlan(ctx, a, id); ok {
		t.Error("a cancelled plan was cancelled again")
	}
	if _, clash, err = store.CreatePlan(ctx, a, plan("A2", day(2026, 12, 10), day(2026, 12, 13))); err != nil || clash != nil {
		t.Errorf("the cancelled plan still holds its days: %+v, %v", clash, err)
	}
}

func TestPGHatcheriesCertificatesAndSeedBatches(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	suffix := time.Now().Format("150405.000")
	a, b := "PSA"+suffix[:6]+suffix[7:], "PSB"+suffix[:6]+suffix[7:]
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check(store.SaveHatchery(ctx, a, Hatchery{Code: "H1", Name: "Trại 1", Approved: false}))
	check(store.SaveHatchery(ctx, a, Hatchery{Code: "H1", Name: "Trại 1 sửa", Address: "Bạc Liêu", LicenseNo: "GP1", Approved: true}))
	check(store.SaveHatchery(ctx, b, Hatchery{Code: "H1", Name: "Trại của HTX khác", Approved: true}))
	if h, ok, err := store.GetHatchery(ctx, a, "H1"); err != nil || !ok || h.Name != "Trại 1 sửa" || !h.Approved || h.LicenseNo != "GP1" {
		t.Fatalf("hatchery = %+v, %v, %v", h, ok, err)
	}
	if list, _ := store.ListHatcheries(ctx, a); len(list) != 1 {
		t.Errorf("hatcheries = %+v", list)
	}

	key := "apps/shrimp-farm/" + a + "/u/kiem-dich-h1.jpg"
	certID, err := store.AddCert(ctx, a, QuarantineCert{HatcheryCode: "H1", CertNo: "KD 1/2026", IssuedOn: day(2026, 11, 28), FileKey: key, Filename: "kiem-dich-H1.jpg", UploadedBySub: "u1", UploadedByName: "N"})
	check(err)
	if _, err := store.AddCert(ctx, a, QuarantineCert{HatcheryCode: "H1", CertNo: "x", IssuedOn: day(2026, 11, 28), FileKey: key, Filename: "f", UploadedBySub: "u", UploadedByName: "n"}); err == nil {
		t.Error("one file key was stored twice")
	}
	if _, err := store.AddCert(ctx, a, QuarantineCert{HatcheryCode: "H9", CertNo: "x", IssuedOn: day(2026, 11, 28), FileKey: key + "2", Filename: "f", UploadedBySub: "u", UploadedByName: "n"}); err == nil {
		t.Error("a certificate of an unknown hatchery was stored")
	}
	if c, ok, err := store.GetCert(ctx, a, certID); err != nil || !ok || c.FileKey != key || !c.IssuedOn.Equal(day(2026, 11, 28)) {
		t.Fatalf("cert = %+v, %v, %v", c, ok, err)
	}
	if _, ok, _ := store.GetCert(ctx, b, certID); ok {
		t.Error("another cooperative reads the certificate")
	}

	check(store.SaveCanal(ctx, a, CanalRoute{Code: "K1", Name: "Kênh", IntakeStatus: IntakeOpen}))
	check(store.SavePond(ctx, a, Pond{Code: "A1", Name: "Ao 1", CanalCode: "K1"}))
	check(store.SavePond(ctx, b, Pond{Code: "A1", Name: "Ao khác"}))
	planID, _, err := store.CreatePlan(ctx, a, CropPlan{PondCode: "A1", SeasonCode: "V1", IntakeFrom: day(2026, 12, 1), IntakeTo: day(2026, 12, 2), StockOn: day(2026, 12, 4), SeedQuantity: 10, CreatedBySub: "u", CreatedByName: "n"})
	check(err)
	batch := SeedBatch{PondCode: "A1", PlanID: planID, HatcheryCode: "H1", CertID: certID, StockedOn: day(2026, 11, 29), PostCount: 150000, SeedSize: "PL12", SPFVerified: true, CreatedBySub: "u1", CreatedByName: "N"}
	id, err := store.CreateSeedBatch(ctx, a, batch)
	check(err)
	noPlan := batch
	noPlan.PlanID = ""
	_, err = store.CreateSeedBatch(ctx, a, noPlan)
	check(err)
	// The composite foreign keys refuse a batch of another cooperative that names this cooperative's certificate or plan.
	if _, err := store.CreateSeedBatch(ctx, b, SeedBatch{PondCode: "A1", HatcheryCode: "H1", CertID: certID, StockedOn: day(2026, 11, 29), PostCount: 1, CreatedBySub: "u", CreatedByName: "n"}); err == nil {
		t.Error("a batch took the certificate of another cooperative")
	}
	list, err := store.ListSeedBatches(ctx, a, 10)
	if err != nil || len(list) != 2 || list[0].CertNo != "KD 1/2026" || list[0].SurvivalPct != nil {
		t.Fatalf("batches = %+v, %v", list, err)
	}
	if ok, err := store.SetSurvival(ctx, a, id, 72.5); err != nil || !ok {
		t.Fatalf("survival = %v, %v", ok, err)
	}
	if ok, _ := store.SetSurvival(ctx, b, id, 10); ok {
		t.Error("another cooperative scored the batch")
	}
	if _, err := store.SetSurvival(ctx, a, id, 101); err == nil {
		t.Error("the CHECK let a survival over 100 in")
	}
	scores, err := store.HatcheryScores(ctx, a)
	if err != nil || len(scores) != 1 || scores[0].Batches != 2 || scores[0].Scored != 1 || scores[0].AvgSurvival == nil || *scores[0].AvgSurvival != 72.5 {
		t.Errorf("scores = %+v, %v", scores, err)
	}
}

func TestPGPondHealth(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	suffix := time.Now().Format("150405.000")
	a, b := "PHA"+suffix[:6]+suffix[7:], "PHB"+suffix[:6]+suffix[7:]
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check(store.SaveCanal(ctx, a, CanalRoute{Code: "K1", Name: "Kênh", IntakeStatus: IntakeOpen}))
	check(store.SavePond(ctx, a, Pond{Code: "A1", Name: "Ao 1", CanalCode: "K1", HouseholdID: "hh1", HouseholdUserID: "kc1"}))
	if p, _, _ := store.GetPond(ctx, a, "A1"); p.HouseholdUserID != "kc1" {
		t.Errorf("household account = %q", p.HouseholdUserID)
	}
	check(store.SaveDrug(ctx, a, Drug{Code: "D1", Name: "Thuốc A", WithdrawalDays: 5, Approved: true}))
	check(store.SaveDrug(ctx, a, Drug{Code: "D2", Name: "Thuốc B", WithdrawalDays: 10, Approved: true}))
	if err := store.SaveDrug(ctx, a, Drug{Code: "D3", Name: "x", WithdrawalDays: 400}); err == nil {
		t.Error("the CHECK let 400 withdrawal days in")
	}
	line := func(kind, drug string, days int, on time.Time, corrects string) PondEvent {
		return PondEvent{PondCode: "A1", Kind: kind, DrugCode: drug, WithdrawalDays: days, EventOn: on, RecordedBySub: "u", RecordedByName: "n", CorrectsID: corrects}
	}
	check(store.AddPondEvent(ctx, a, line(EventDrug, "D1", 5, day(2026, 11, 20), "")))
	check(store.AddPondEvent(ctx, a, line(EventDrug, "D2", 10, day(2026, 11, 18), "")))
	check(store.AddPondEvent(ctx, a, line(EventLime, "", 0, day(2026, 11, 21), "")))
	if p, _, _ := store.GetPond(ctx, a, "A1"); p.WithdrawalUntil == nil || !p.WithdrawalUntil.Equal(day(2026, 11, 28)) {
		t.Fatalf("withdrawal_until = %v, want 28 Nov (18 Nov + 10)", p.WithdrawalUntil)
	}
	if err := store.AddPondEvent(ctx, a, line(EventLime, "D1", 5, day(2026, 11, 21), "")); err == nil {
		t.Error("a LIME line with a drug passed the CHECK")
	}
	events, err := store.ListPondEvents(ctx, a, "A1", 10)
	check(err)
	var d2 string
	for _, e := range events {
		if e.DrugCode == "D2" {
			d2 = e.ID
		}
	}
	check(store.AddPondEvent(ctx, a, line(EventOther, "", 0, day(2026, 11, 18), d2)))
	if p, _, _ := store.GetPond(ctx, a, "A1"); p.WithdrawalUntil == nil || !p.WithdrawalUntil.Equal(day(2026, 11, 25)) {
		t.Fatalf("after correcting D2, withdrawal_until = %v, want 25 Nov (20 Nov + 5)", p.WithdrawalUntil)
	}
	if err := store.AddPondEvent(ctx, a, line(EventOther, "", 0, day(2026, 11, 18), d2)); !errors.Is(err, errAlreadyCorrected) {
		t.Errorf("second correction: %v", err)
	}
	if e, ok, _ := store.GetPondEvent(ctx, a, d2); !ok || !e.Corrected {
		t.Errorf("corrected line = %+v", e)
	}
	if _, ok, _ := store.GetPondEvent(ctx, b, d2); ok {
		t.Error("another cooperative reads the line")
	}

	id1, err := store.CreateIncident(ctx, a, Incident{PondCode: "A1", ReportedOn: day(2026, 11, 30), Symptoms: "nổi đầu", PhotoKeys: []string{"k1", "k2"}, ReportedBySub: "u", ReportedByName: "n"})
	check(err)
	id2, err := store.CreateIncident(ctx, a, Incident{PondCode: "A1", ReportedOn: day(2026, 11, 30), Symptoms: "chết rải rác", ReportedBySub: "u", ReportedByName: "n"})
	check(err)
	if p, _, _ := store.GetPond(ctx, a, "A1"); !p.DiseaseLock {
		t.Fatal("the pond is not locked")
	}
	if inc, ok, _ := store.GetIncident(ctx, a, id1); !ok || len(inc.PhotoKeys) != 2 || inc.Status != "OPEN" {
		t.Errorf("incident = %+v", inc)
	}
	if ok, _ := store.CloseIncident(ctx, b, id1, "x", day(2026, 12, 1)); ok {
		t.Error("another cooperative closed the report")
	}
	ok, err := store.CloseIncident(ctx, a, id1, "Quản lý", day(2026, 12, 1))
	if err != nil || !ok {
		t.Fatalf("close = %v, %v", ok, err)
	}
	if p, _, _ := store.GetPond(ctx, a, "A1"); !p.DiseaseLock {
		t.Error("the pond was unlocked while another report is open")
	}
	if ok, _ := store.CloseIncident(ctx, a, id1, "Quản lý", day(2026, 12, 1)); ok {
		t.Error("a closed report was closed again")
	}
	_, _ = store.CloseIncident(ctx, a, id2, "Quản lý", day(2026, 12, 1))
	if p, _, _ := store.GetPond(ctx, a, "A1"); p.DiseaseLock {
		t.Error("the pond is locked with no open report")
	}
	list, _ := store.ListIncidents(ctx, a, 10)
	if len(list) != 2 || list[0].ClosedOn == nil {
		t.Errorf("incidents = %+v", list)
	}

	check(store.AddAdvisory(ctx, a, Advisory{CanalCode: "K1", IssuedOn: day(2026, 11, 30), IntakeStatus: IntakeBlocked, Source: "Chi cục", Message: "Chặn", CreatedByName: "n"}))
	if c, _, _ := store.GetCanal(ctx, a, "K1"); c.IntakeStatus != IntakeBlocked {
		t.Errorf("canal = %+v", c)
	}
	if err := store.AddAdvisory(ctx, b, Advisory{CanalCode: "K1", IssuedOn: day(2026, 11, 30), IntakeStatus: IntakeOpen, Message: "x", CreatedByName: "n"}); err == nil {
		t.Error("another cooperative advised this canal")
	}
	if adv, _ := store.ListAdvisories(ctx, a, 5); len(adv) != 1 || adv[0].Source != "Chi cục" {
		t.Errorf("advisories = %+v", adv)
	}
}

func TestPGHarvestSales(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	suffix := time.Now().Format("150405.000")
	a, b := "PLA"+suffix[:6]+suffix[7:], "PLB"+suffix[:6]+suffix[7:]
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check(store.SavePond(ctx, a, Pond{Code: "A1", Name: "Ao 1"}))
	check(store.SavePond(ctx, a, Pond{Code: "A2", Name: "Ao 2"}))
	s1, err := store.CreateSchedule(ctx, a, HarvestSchedule{PondCode: "A1", PlannedOn: day(2026, 12, 10), ExpectedG: 500000, ExpectedSize: 50, CreatedByName: "n"})
	check(err)
	s2, err := store.CreateSchedule(ctx, a, HarvestSchedule{PondCode: "A2", PlannedOn: day(2026, 12, 10), ExpectedG: 400000, ExpectedSize: 60, CreatedByName: "n"})
	check(err)
	s3, err := store.CreateSchedule(ctx, a, HarvestSchedule{PondCode: "A2", PlannedOn: day(2026, 12, 20), ExpectedG: 1, ExpectedSize: 60, CreatedByName: "n"})
	check(err)
	if ok, _ := store.CancelSchedule(ctx, a, s3); !ok {
		t.Error("cancel")
	}
	if _, err := store.CreateRFQ(ctx, a, LotRFQ{Title: "x", HarvestOn: day(2026, 12, 10), CreatedByName: "n"}, []string{s1, s3}); !errors.Is(err, errScheduleTaken) {
		t.Fatalf("a cancelled schedule was offered: %v", err)
	}
	if list, _ := store.ListRFQs(ctx, a, 10); len(list) != 0 {
		t.Fatal("the failed lot was kept")
	}
	// Triple Red-Lock at offering: a drug written after the schedule keeps A1 inside its withdrawal on the lot's day.
	_, err = store.pool.Exec(ctx, `UPDATE ponds SET withdrawal_until = $3::date WHERE htx_code = $1 AND code = $2`, a, "A1", "2026-12-10")
	check(err)
	var locked *redLockError
	if _, err := store.CreateRFQ(ctx, a, LotRFQ{Title: "z", HarvestOn: day(2026, 12, 10), CreatedByName: "n"}, []string{s2, s1}); !errors.As(err, &locked) ||
		locked.Pond != "A1" || !locked.Until.Equal(day(2026, 12, 10)) {
		t.Fatalf("a pond inside its withdrawal was offered: %v", err)
	}
	if list, _ := store.ListRFQs(ctx, a, 10); len(list) != 0 {
		t.Fatal("the refused lot was kept")
	}
	_, err = store.pool.Exec(ctx, `UPDATE ponds SET withdrawal_until = $3::date WHERE htx_code = $1 AND code = $2`, a, "A1", "2026-12-09")
	check(err)
	rfq, err := store.CreateRFQ(ctx, a, LotRFQ{Title: "Lô K1", HarvestOn: day(2026, 12, 10), CreatedByName: "n"}, []string{s1, s2})
	check(err)
	if _, err := store.CreateRFQ(ctx, a, LotRFQ{Title: "y", HarvestOn: day(2026, 12, 10), CreatedByName: "n"}, []string{s1}); !errors.Is(err, errScheduleTaken) {
		t.Errorf("a schedule was offered twice: %v", err)
	}
	got, items, ok, err := store.GetRFQ(ctx, a, rfq)
	if err != nil || !ok || got.Status != "OPEN" || len(items) != 2 || items[0].Status != "OFFERED" {
		t.Fatalf("rfq = %+v %+v %v %v", got, items, ok, err)
	}
	if _, _, ok, _ := store.GetRFQ(ctx, b, rfq); ok {
		t.Error("another cooperative reads the lot")
	}
	check(store.AddQuote(ctx, a, BuyerQuote{RfqID: rfq, BuyerName: "Tư", SizeFrom: 40, SizeTo: 60, PriceVNDPerKg: 185000, CreatedByName: "n"}))
	if err := store.AddQuote(ctx, a, BuyerQuote{RfqID: rfq, BuyerName: "Tư", SizeFrom: 60, SizeTo: 40, PriceVNDPerKg: 1, CreatedByName: "n"}); err == nil {
		t.Error("an upside-down band passed the CHECK")
	}
	if q, _ := store.ListQuotes(ctx, a, rfq); len(q) != 1 || q[0].PriceVNDPerKg != 185000 {
		t.Errorf("quotes = %+v", q)
	}
	if ok, _ := store.AwardRFQ(ctx, a, rfq, "Tư"); !ok {
		t.Fatal("award")
	}
	if ok, _ := store.AwardRFQ(ctx, a, rfq, "Năm"); ok {
		t.Error("awarded twice")
	}
	ticket := WeighTicket{RfqID: rfq, PondCode: "A1", GrossG: 250500, IcePctX10: 50, NetG: 237975, SizePerKg: 52, PriceVNDPerKg: 185000, AmountVND: 44025375, BuyerName: "Tư", BuyerToken: "tok" + suffix, WeighedByName: "n"}
	tid, err := store.AddTicket(ctx, a, ticket)
	check(err)
	bad := ticket
	bad.BuyerToken, bad.NetG = "tok2"+suffix, 300000 // more than gross
	if _, err := store.AddTicket(ctx, a, bad); err == nil {
		t.Error("net over gross passed the CHECK")
	}
	if tk, ok, _ := store.GetTicketByToken(ctx, a, ticket.BuyerToken); !ok || tk.ID != tid || tk.AmountVND != 44025375 {
		t.Errorf("by token = %+v", tk)
	}
	if _, ok, _ := store.GetTicketByToken(ctx, b, ticket.BuyerToken); ok {
		t.Error("the token works for another cooperative")
	}
	now := time.Now()
	if ok, _ := store.ConfirmMember(ctx, a, tid, "Hộ Ba", false, now); !ok {
		t.Error("member confirm")
	}
	if ok, _ := store.ConfirmMember(ctx, a, tid, "x", true, now); ok {
		t.Error("member confirmed twice")
	}
	if ok, _ := store.ConfirmBuyer(ctx, a, ticket.BuyerToken, now); !ok {
		t.Error("buyer confirm")
	}
	if ok, _ := store.VoidTicket(ctx, a, tid); ok {
		t.Error("a ticket confirmed by both sides was voided")
	}
	list, err := store.ListTickets(ctx, a, rfq)
	if err != nil || len(list) != 1 || list[0].MemberConfirmedAt == nil || list[0].BuyerConfirmedAt == nil {
		t.Fatalf("tickets = %+v, %v", list, err)
	}
	h, err := store.CreateHarvest(ctx, a, Harvest{PondCode: "A1", HarvestedOn: day(2026, 12, 10), WeightKg: 237.975, SizePerKg: 52, RfqID: rfq}, func(Harvest) error { return nil })
	check(err)
	if has, _ := store.HasRFQHarvest(ctx, a, rfq, "A1"); !has {
		t.Error("HasRFQHarvest")
	}
	if has, _ := store.HasRFQHarvest(ctx, a, rfq, "A2"); has {
		t.Error("HasRFQHarvest of A2")
	}
	_ = h
	if ok, err := store.CloseRFQ(ctx, a, rfq, day(2026, 12, 10)); err != nil || !ok {
		t.Fatalf("close = %v, %v", ok, err)
	}
	if _, items, _, _ := store.GetRFQ(ctx, a, rfq); items[0].Status != "SOLD" || items[1].Status != "SOLD" {
		t.Errorf("schedules after close = %+v", items)
	}
	if ok, _ := store.CloseRFQ(ctx, a, rfq, day(2026, 12, 10)); ok {
		t.Error("closed twice")
	}
}
