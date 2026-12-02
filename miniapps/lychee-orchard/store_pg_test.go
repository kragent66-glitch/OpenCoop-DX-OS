// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

// Runs the pgx store against a throwaway PostgreSQL, only when LYCHEE_TEST_DB_URL is set (CI and the normal run have no
// database):
//
//	LYCHEE_TEST_DB_URL=postgresql://user:password@127.0.0.1:5432/db go test -run PG ./...
//
// Every test creates its own schema, applies migrations/001_init.sql in it and drops it at the end. The db-integration job of
// the CI runs them (scripts/db-integration.sh); the SQL text test in store_test.go pins the lock order on every run.
func pgStore(t *testing.T) *PgStore {
	t.Helper()
	raw := os.Getenv("LYCHEE_TEST_DB_URL")
	if raw == "" {
		t.Skip("LYCHEE_TEST_DB_URL is not set")
	}
	if !localDSN(raw) {
		t.Fatal("LYCHEE_TEST_DB_URL must point at 127.0.0.1 or localhost only (no ?host=, no fallback host): this test creates and drops a schema")
	}
	ctx := context.Background()
	schema := fmt.Sprintf("lychee_t_%d", time.Now().UnixNano())
	migration, err := os.ReadFile("migrations/001_init.sql")
	if err != nil {
		t.Fatal(err)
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

func pgFixture(t *testing.T, store *PgStore, htx string, phiDays int) (Product, string) {
	t.Helper()
	ctx := context.Background()
	if err := store.SaveBlock(ctx, htx, Block{Code: "B1", Name: "Vườn 1", PUC: "VN-PUC-1", GlobalGAP: "GG-1", AreaM2: 1000, TreeCount: 20}); err != nil {
		t.Fatal(err)
	}
	product, err := store.SaveProduct(ctx, htx, Product{Name: "Thuốc A", ActiveIngredient: "abc", PhiDays: phiDays}, nil)
	if err != nil {
		t.Fatal(err)
	}
	return product, vnDay(time.Now())
}

func sprayOn(block, day, product string) SprayInput {
	return SprayInput{BlockCode: block, SprayedOn: day, ProductID: product, DoseAmount: 5, DoseUnit: "ML_PER_16L", Tanks: 3, RecordedBySub: "u1", RecordedByName: "An"}
}

func lotOn(block, day string, kg int) LotInput {
	return LotInput{BlockCode: block, HarvestedOn: day, QuantityKg: kg, Source: "form", RecordedBySub: "u1", RecordedByName: "An"}
}

// The three PHI sub-cases through the real SQL, and the flags a spray and a void set.
func TestPGPhiGateFlagsAndVoid(t *testing.T) {
	store, ctx, htx := pgStore(t), context.Background(), "PGA"
	product, today := pgFixture(t, store, htx, 4)

	// No spray: the lot is taken, with the block's PUC and certificate.
	lot, err := store.RecordLot(ctx, htx, lotOn("B1", addDays(today, -3), 100), today, nil)
	if err != nil || lot.PUC != "VN-PUC-1" || lot.GlobalGAP != "GG-1" || lot.PhiClearFrom != "" || lot.PhiBreach {
		t.Fatalf("lot without a spray = %+v, %v", lot, err)
	}
	// A spray 5 days ago with 4 days of interval clears yesterday: that lot (3 days ago) is now flagged, the spray is kept.
	res, err := store.RecordSpray(ctx, htx, sprayOn("B1", addDays(today, -5), product.ID), today, nil)
	if err != nil || res.Spray.PhiUntil != addDays(today, -1) || len(res.Breached) != 1 || res.Breached[0] != lot.Code {
		t.Fatalf("spray = %+v, %v", res, err)
	}
	var blocked *PhiBlockedError
	if _, err := store.RecordLot(ctx, htx, lotOn("B1", addDays(today, -2), 100), today, nil); !errors.As(err, &blocked) || blocked.Until != addDays(today, -1) || blocked.Product != "Thuốc A" {
		t.Fatalf("lot inside the period: %v", err)
	}
	// The exact phi_until day passes.
	exact, err := store.RecordLot(ctx, htx, lotOn("B1", addDays(today, -1), 100), today, nil)
	if err != nil || exact.PhiClearFrom != addDays(today, -1) || exact.PhiBreach {
		t.Fatalf("lot on the phi_until day = %+v, %v", exact, err)
	}
	// A spray dated after the lot day blocks a lot on an earlier day, whatever the date of the spray.
	late, err := store.RecordSpray(ctx, htx, sprayOn("B1", today, product.ID), today, nil)
	if err != nil || len(late.Breached) != 1 || late.Breached[0] != exact.Code {
		t.Fatalf("late spray = %+v, %v", late, err)
	}
	if _, err := store.RecordLot(ctx, htx, lotOn("B1", addDays(today, -2), 50), today, nil); !errors.As(err, &blocked) || blocked.Until != addDays(today, 4) {
		t.Fatalf("lot before a later spray: %v", err)
	}
	if v, err := store.PhiClear(ctx, htx, "B1", addDays(today, 4)); err != nil || !v.Known || !v.Active || !v.OK || v.Until != addDays(today, 4) {
		t.Fatalf("verdict on the clear day = %+v, %v", v, err)
	}
	if v, _ := store.PhiClear(ctx, htx, "B1", today); v.OK || v.Product != "Thuốc A" {
		t.Fatalf("verdict inside the period = %+v", v)
	}
	if v, _ := store.PhiClear(ctx, htx, "NOPE", today); v.Known {
		t.Error("a block that does not exist is known")
	}
	// Voiding the late spray lifts the flag of the lot of yesterday, and the first spray still flags the lot of 3 days ago.
	void, err := store.VoidSpray(ctx, htx, late.Spray.ID, "ghi nhầm", "m1", nil)
	if err != nil || len(void.Cleared) != 1 || void.Cleared[0] != exact.Code || len(void.Breached) != 0 {
		t.Fatalf("void = %+v, %v", void, err)
	}
	lots, _ := store.Lots(ctx, htx, 10)
	flags := map[string]bool{}
	for _, l := range lots {
		flags[l.Code] = l.PhiBreach
	}
	if !flags[lot.Code] || flags[exact.Code] {
		t.Errorf("flags after the void = %v", flags)
	}
	if _, err := store.VoidSpray(ctx, htx, late.Spray.ID, "lại", "m1", nil); err == nil {
		t.Error("a spray was voided twice")
	}
	if err := store.SetApproval(ctx, htx, product.ID, false, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := store.RecordSpray(ctx, htx, sprayOn("B1", today, product.ID), today, nil); err == nil {
		t.Error("an unapproved product was sprayed")
	}
	var window *WindowError
	if _, err := store.RecordSpray(ctx, htx, sprayOn("B1", addDays(today, -8), product.ID), today, nil); !errors.As(err, &window) {
		t.Errorf("spray 8 days ago: %v", err)
	}
	if _, err := store.RecordLot(ctx, htx, lotOn("B1", addDays(today, -4), 5), today, nil); !errors.As(err, &window) {
		t.Errorf("lot 4 days ago: %v", err)
	}
	// Another cooperative sees nothing of it.
	if other, _ := store.Lots(ctx, "PGB", 10); len(other) != 0 {
		t.Errorf("another cooperative sees %d lots", len(other))
	}
	if _, err := store.RecordLot(ctx, "PGB", lotOn("B1", today, 5), today, nil); err == nil {
		t.Error("a lot was recorded on a block of another cooperative")
	}
}

// Review Focus 1: a spray and a lot on one block at the same moment never both pass the gate unflagged.
func TestPGConcurrentSprayAndLotNeverEscapeTheFlag(t *testing.T) {
	store, ctx, htx := pgStore(t), context.Background(), "PGA"
	product, today := pgFixture(t, store, htx, 10)
	both, onlyOne := 0, 0
	for round := 0; round < 50; round++ {
		block := fmt.Sprintf("R%d", round)
		if err := store.SaveBlock(ctx, htx, Block{Code: block, Name: block}); err != nil {
			t.Fatal(err)
		}
		var wait sync.WaitGroup
		var sprayRes SprayResult
		var sprayErr, lotErr error
		var lot HarvestLot
		start := make(chan struct{})
		wait.Add(2)
		go func() {
			defer wait.Done()
			<-start
			sprayRes, sprayErr = store.RecordSpray(ctx, htx, sprayOn(block, today, product.ID), today, nil)
		}()
		go func() {
			defer wait.Done()
			<-start
			lot, lotErr = store.RecordLot(ctx, htx, lotOn(block, today, 10), today, nil)
		}()
		close(start)
		wait.Wait()
		if sprayErr != nil {
			t.Fatalf("round %d: spray: %v", round, sprayErr)
		}
		var blocked *PhiBlockedError
		if lotErr != nil && !errors.As(lotErr, &blocked) {
			t.Fatalf("round %d: lot: %v", round, lotErr)
		}
		if lotErr != nil {
			onlyOne++
			continue
		}
		both++
		lots, _ := store.Lots(ctx, htx, 200)
		for _, l := range lots {
			if l.Code == lot.Code && !l.PhiBreach && l.HarvestedOn < sprayRes.Spray.PhiUntil {
				t.Fatalf("round %d: lot %s escaped the flag (harvested %s, phi_until %s)", round, l.Code, l.HarvestedOn, sprayRes.Spray.PhiUntil)
			}
		}
	}
	t.Logf("50 rounds: %d with both written (lot flagged), %d with the lot refused", both, onlyOne)
}

func TestPGLotAndBatchNumbersAreUniqueUnderConcurrency(t *testing.T) {
	store, ctx, htx := pgStore(t), context.Background(), "PGA"
	_, today := pgFixture(t, store, htx, 4)
	var wait sync.WaitGroup
	codes, batches := make(chan string, 6), make(chan string, 6)
	for i := 0; i < 6; i++ {
		wait.Add(1)
		go func() {
			defer wait.Done()
			if lot, err := store.RecordLot(ctx, htx, lotOn("B1", today, 10), today, nil); err != nil {
				t.Error(err)
			} else {
				codes <- lot.Code
			}
			if b, err := store.CreateBatch(ctx, htx, BatchInput{Market: "JP", CreatedBySub: "u1", CreatedByName: "An"}, today); err != nil {
				t.Error(err)
			} else {
				batches <- b.Code
			}
		}()
	}
	wait.Wait()
	close(codes)
	close(batches)
	for name, ch := range map[string]chan string{"lot": codes, "batch": batches} {
		seen := map[string]bool{}
		for code := range ch {
			if seen[code] {
				t.Errorf("%s code %s given twice", name, code)
			}
			seen[code] = true
		}
		if len(seen) != 6 {
			t.Errorf("%d %s codes, want 6", len(seen), name)
		}
	}
	if lots, _ := store.Lots(ctx, htx, 10); len(lots) != 6 || lots[len(lots)-1].Code != lotCode("B1", today, 1) {
		t.Errorf("lots = %+v", lots)
	}
}

// A failing hook (the core did not take the audit entry) leaves nothing behind, on every path that takes one.
func TestPGHookFailureRollsEverythingBack(t *testing.T) {
	store, ctx, htx := pgStore(t), context.Background(), "PGA"
	product, today := pgFixture(t, store, htx, 4)
	boom := errors.New("core down")
	fail := func(context.Context, TxResult) error { return boom }
	var notAccepted *CoreNotAccepted
	if _, err := store.RecordLot(ctx, htx, lotOn("B1", today, 10), today, fail); !errors.As(err, &notAccepted) || !errors.Is(err, boom) {
		t.Fatalf("lot: %v", err)
	}
	if lots, _ := store.Lots(ctx, htx, 10); len(lots) != 0 {
		t.Fatalf("a lot was kept: %+v", lots)
	}
	if _, err := store.RecordSpray(ctx, htx, sprayOn("B1", today, product.ID), today, fail); !errors.As(err, &notAccepted) {
		t.Fatalf("spray: %v", err)
	}
	if sprays, _ := store.Sprays(ctx, htx, "", 10); len(sprays) != 0 {
		t.Fatalf("a spray was kept: %+v", sprays)
	}
	lot, err := store.RecordLot(ctx, htx, lotOn("B1", today, 10), today, nil)
	if err != nil {
		t.Fatal(err)
	}
	res, err := store.RecordSpray(ctx, htx, sprayOn("B1", today, product.ID), today, nil)
	if err != nil || len(res.Breached) != 1 {
		t.Fatalf("spray = %+v, %v", res, err)
	}
	if _, err := store.VoidSpray(ctx, htx, res.Spray.ID, "nhầm", "m1", fail); !errors.As(err, &notAccepted) {
		t.Fatalf("void: %v", err)
	}
	if sprays, _ := store.Sprays(ctx, htx, "B1", 10); len(sprays) != 1 || sprays[0].Voided {
		t.Fatalf("the void was kept: %+v", sprays)
	}
	if lots, _ := store.Lots(ctx, htx, 10); !lots[0].PhiBreach || lots[0].Code != lot.Code {
		t.Fatalf("the flag was lifted by a void that rolled back: %+v", lots)
	}
}

func TestPGExportBatchRules(t *testing.T) {
	store, ctx, htx := pgStore(t), context.Background(), "PGA"
	product, today := pgFixture(t, store, htx, 4)
	good, err := store.RecordLot(ctx, htx, lotOn("B1", addDays(today, -3), 100), today, nil)
	if err != nil {
		t.Fatal(err)
	}
	other, _ := store.RecordLot(ctx, htx, lotOn("B1", addDays(today, -2), 50), today, nil)
	batch, err := store.CreateBatch(ctx, htx, BatchInput{Market: "US", PackhouseCode: "PH1", CreatedBySub: "u1", CreatedByName: "An"}, today)
	if err != nil || batch.Code != batchCode(htx, today, 1) || batch.Status != "OPEN" {
		t.Fatalf("batch = %+v, %v", batch, err)
	}
	if _, err := store.CreateBatch(ctx, htx, BatchInput{Market: "XX"}, today); err == nil {
		t.Error("an unknown market was accepted")
	}
	for _, lot := range []string{good.Code, other.Code} {
		if err := store.AddLot(ctx, htx, batch.Code, lot); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.AddLot(ctx, htx, batch.Code, good.Code); err == nil {
		t.Error("a lot was added twice")
	}
	if err := store.RemoveLot(ctx, htx, batch.Code, other.Code); err != nil {
		t.Fatal(err)
	}
	var rule *RuleError
	if _, _, err := store.CloseBatch(ctx, htx, batch.Code, "m1", nil); !errors.As(err, &rule) {
		t.Fatalf("US without irradiation closed: %v", err)
	}
	if err := store.SaveIrradiation(ctx, htx, batch.Code, Irradiation{Facility: "TT", On: today, DoseKgy: 0}, nil); err == nil {
		t.Error("a partial irradiation record was saved")
	}
	if err := store.SaveIrradiation(ctx, htx, batch.Code, Irradiation{Facility: "Trung tâm chiếu xạ", On: today, DoseKgy: 0.4, CertNo: "CX-1"}, nil); err != nil {
		t.Fatal(err)
	}
	hooked := false
	closed, lots, err := store.CloseBatch(ctx, htx, batch.Code, "m1", func(context.Context, TxResult) error { hooked = true; return nil })
	if err != nil || !hooked || closed.Status != "CLOSED" || closed.ClosedBySub != "m1" || closed.Irradiation == nil || closed.Irradiation.DoseKgy != 0.4 || len(lots) != 1 {
		t.Fatalf("close = %+v, %+v, %v", closed, lots, err)
	}
	// Closed means closed.
	if err := store.AddLot(ctx, htx, batch.Code, other.Code); !errors.As(err, &rule) {
		t.Errorf("a lot was added to a closed batch: %v", err)
	}
	if err := store.SaveIrradiation(ctx, htx, batch.Code, Irradiation{Facility: "TT", On: today, DoseKgy: 1, CertNo: "x"}, nil); !errors.As(err, &rule) {
		t.Errorf("the irradiation of a closed batch changed: %v", err)
	}
	if _, _, err := store.CloseBatch(ctx, htx, batch.Code, "m1", nil); !errors.As(err, &rule) {
		t.Errorf("a batch closed twice: %v", err)
	}
	// A spray recorded after the close still flags the lot, which stays in the closed batch.
	if _, err := store.RecordSpray(ctx, htx, sprayOn("B1", today, product.ID), today, nil); err != nil {
		t.Fatal(err)
	}
	got, inBatch, found, err := store.Batch(ctx, htx, batch.Code)
	if err != nil || !found || got.Status != "CLOSED" || len(inBatch) != 1 || !inBatch[0].PhiBreach {
		t.Fatalf("closed batch after a spray = %+v, %+v, %v, %v", got, inBatch, found, err)
	}
	// A breached lot is refused by a new batch.
	next, _ := store.CreateBatch(ctx, htx, BatchInput{Market: "JP", CreatedBySub: "u1", CreatedByName: "An"}, today)
	if err := store.AddLot(ctx, htx, next.Code, other.Code); !errors.As(err, &rule) {
		t.Errorf("a breached lot entered a batch: %v", err)
	}
	if all, _ := store.Batches(ctx, htx); len(all) != 2 {
		t.Errorf("batches = %+v", all)
	}
}

// The farmer scope is judged on the locked block row: the household account of the block must be the caller's.
func TestPGOwnerScopeIsCheckedUnderTheLock(t *testing.T) {
	store, ctx, htx := pgStore(t), context.Background(), "PGA"
	product, today := pgFixture(t, store, htx, 4)
	if err := store.SaveBlock(ctx, htx, Block{Code: "B1", Name: "Vườn 1", HouseholdID: "hh1", HouseholdUserID: "farmer-1"}); err != nil {
		t.Fatal(err)
	}
	in := sprayOn("B1", today, product.ID)
	var notYours *NotYourBlockError
	in.OwnerSub = "farmer-2"
	if _, err := store.RecordSpray(ctx, htx, in, today, nil); !errors.As(err, &notYours) {
		t.Fatalf("another farmer: %v", err)
	}
	in.OwnerSub = "farmer-1"
	if _, err := store.RecordSpray(ctx, htx, in, today, nil); err != nil {
		t.Fatalf("the household's account: %v", err)
	}
	lot := lotOn("B1", addDays(today, -3), 10)
	lot.OwnerSub = "farmer-2"
	if _, err := store.RecordLot(ctx, htx, lot, today, nil); !errors.As(err, &notYours) {
		t.Fatalf("lot for another farmer: %v", err)
	}
}

// The SQL of seed-demo, of the dashboard and of phi-watch against the real tables.
func TestPGSeedOverviewAndDueTomorrow(t *testing.T) {
	store, ctx, htx := pgStore(t), context.Background(), "PGA"
	today := vnDay(time.Now())
	counts, err := store.Seed(ctx, htx, today)
	if err != nil || counts != (SeedCounts{Blocks: 4, Sprays: 4, Lots: 2, Batches: 1}) {
		t.Fatalf("seed = %+v, %v", counts, err)
	}
	for _, day := range []string{today, addDays(today, 3)} { // Review Focus 5: a rerun on any day adds nothing
		if again, err := store.Seed(ctx, htx, day); err != nil || again != (SeedCounts{}) {
			t.Fatalf("seed again on %s = %+v, %v", day, again, err)
		}
	}
	if other, err := store.Seed(ctx, "PGB", today); err != nil || other.Blocks != 4 {
		t.Fatalf("another cooperative = %+v, %v", other, err)
	}
	o, err := store.Overview(ctx, htx, today)
	if err != nil || o != (Overview{ActiveBlocks: 4, BlocksInPhi: 2, Kg30Days: 2000, OpenBatches: 1}) {
		t.Fatalf("overview = %+v, %v", o, err)
	}
	due, err := store.DueTomorrow(ctx, htx, addDays(today, 1), 10)
	if err != nil || len(due) != 1 || due[0].BlockCode != "B4" || due[0].Until != addDays(today, 1) {
		t.Fatalf("due tomorrow = %+v, %v", due, err)
	}
	if v, _ := store.PhiClear(ctx, htx, "B2", today); v.OK || v.Product != "Azoxystrobin" || v.Until != addDays(today, 11) {
		t.Errorf("B2 verdict = %+v", v)
	}
	if v, _ := store.PhiClear(ctx, htx, "B1", today); !v.OK {
		t.Errorf("B1 verdict = %+v", v)
	}
	_, lots, found, err := store.Batch(ctx, htx, batchCode(htx, today, 1))
	if err != nil || !found || len(lots) != 2 {
		t.Fatalf("seeded batch = %+v, %v, %v", lots, found, err)
	}
	// the seeded lots passed no gate but would pass it: B1 and B3 were harvested on or after their phi_until
	sprays, _ := store.Sprays(ctx, htx, "", 10)
	for _, l := range lots {
		var ofBlock []Spray
		for _, s := range sprays {
			if s.BlockCode == l.BlockCode {
				ofBlock = append(ofBlock, s)
			}
		}
		if ok, _, _ := phiClearOn(ofBlock, l.HarvestedOn); !ok || l.PhiBreach {
			t.Errorf("seeded lot %+v", l)
		}
	}
}

func TestPGHarvestWeightIsHalfOpenAndPerCooperative(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	pgFixture(t, store, "PGA", 4)
	pgFixture(t, store, "PGB", 4)
	from, to := time.Date(2026, 10, 1, 0, 0, 0, 0, time.FixedZone("+07", 7*3600)), time.Date(2027, 1, 1, 0, 0, 0, 0, time.FixedZone("+07", 7*3600))
	if kg, err := store.HarvestWeight(ctx, "PGA", from, to); err != nil || kg != nil {
		t.Fatalf("no rows = %v, %v", kg, err)
	}
	// The window of RecordLot is a few days, so the rows are written straight into the table.
	for _, row := range []struct{ htx, on string }{{"PGA", "2026-09-30"}, {"PGA", "2026-10-01"}, {"PGA", "2026-12-31"}, {"PGA", "2027-01-01"}, {"PGB", "2026-11-01"}} {
		weight := map[string]int{"2026-09-30": 1000, "2026-10-01": 100, "2026-12-31": 20, "2027-01-01": 1000, "2026-11-01": 7000}[row.on]
		if _, err := store.pool.Exec(ctx, `INSERT INTO harvest_lots (htx_code, lot_code, block_code, harvested_on, quantity_kg, puc_code, globalgap_cert_no, source, recorded_by_sub, recorded_by_name)
VALUES ($1, 'B1-'||$2::text, 'B1', $2::date, $3, 'P', 'G', 'form', 'u1', 'An')`, row.htx, row.on, weight); err != nil {
			t.Fatal(err)
		}
	}
	if kg, err := store.HarvestWeight(ctx, "PGA", from, to); err != nil || kg == nil || *kg != 120 {
		t.Errorf("Q4 = %v, %v", kg, err)
	}
}
