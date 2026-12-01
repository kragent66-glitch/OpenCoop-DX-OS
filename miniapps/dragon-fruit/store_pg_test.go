// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

// Runs the pgx store against a throwaway PostgreSQL, only when DRAGON_TEST_DB_URL is set (CI and the normal run have no
// database):
//
//	DRAGON_TEST_DB_URL=postgresql://user:password@127.0.0.1:5432/db go test -run PG ./...
//
// Each test makes its own schema df_test_<n>, runs every file of migrations/ in it, in name order and one transaction
// per file as ./dxos does, and never drops it: use a database you throw away.
func pgStore(t *testing.T) *PgStore {
	t.Helper()
	raw := os.Getenv("DRAGON_TEST_DB_URL")
	if raw == "" {
		t.Skip("DRAGON_TEST_DB_URL is not set")
	}
	parsed, err := url.Parse(raw)
	if err != nil || (parsed.Hostname() != "127.0.0.1" && parsed.Hostname() != "localhost") {
		t.Fatal("DRAGON_TEST_DB_URL must point at 127.0.0.1 or localhost: this test writes rows")
	}
	ctx := context.Background()
	schema := fmt.Sprintf("df_test_%d", time.Now().UnixNano())
	conn, err := pgx.Connect(ctx, raw)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	if _, err := conn.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	files, _ := filepath.Glob("migrations/*.sql")
	for _, file := range files {
		sql, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		tx, err := conn.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec(ctx, "SET LOCAL search_path = "+schema); err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec(ctx, string(sql)); err != nil {
			t.Fatalf("%s: %v", file, err)
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
	}
	store, err := NewPgStore(ctx, raw, schema)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(store.Close)
	return store
}

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func TestPGCatalogue(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	for _, m := range defaultMarkets {
		check(t, store.SaveMarket(ctx, "BT", m))
	}
	check(t, store.SaveMarket(ctx, "TC", Market{Code: "VN", NameVI: "Khác", Active: true}))
	markets, err := store.ListMarkets(ctx, "BT")
	if err != nil || len(markets) != 6 || markets[0].Code != "CN" || !markets[0].RequiresPUC {
		t.Fatalf("markets = %+v, %v", markets, err)
	}
	area := GrowingArea{Code: "BT-HTN-001", AllowedMarkets: []string{"CN", "EU"}, ValidFrom: day("2026-01-01"), ValidTo: day("2027-12-31")}
	check(t, store.SaveGrowingArea(ctx, "BT", area))
	ok, err := store.SetGrowingAreaCert(ctx, "BT", "BT-HTN-001", "k1")
	if err != nil || !ok {
		t.Fatalf("set cert: %v %v", ok, err)
	}
	area.AllowedMarkets = []string{"CN"}
	check(t, store.SaveGrowingArea(ctx, "BT", area)) // a change keeps the certificate
	got, found, err := store.GetGrowingArea(ctx, "BT", "BT-HTN-001")
	if err != nil || !found || got.CertFileKey != "k1" || len(got.AllowedMarkets) != 1 || !got.ValidTo.Equal(day("2027-12-31")) {
		t.Fatalf("area = %+v, %v, %v", got, found, err)
	}
	if _, found, _ := store.GetGrowingArea(ctx, "TC", "BT-HTN-001"); found {
		t.Error("another cooperative sees the code")
	}
	check(t, store.SaveFacility(ctx, "BT", Facility{Code: "PHC-1", Name: "Nhà đóng gói", AllowedMarkets: []string{"CN"}, ValidTo: day("2027-06-30")}))
	if facilities, err := store.ListFacilities(ctx, "BT"); err != nil || len(facilities) != 1 || facilities[0].Name != "Nhà đóng gói" {
		t.Fatalf("facilities = %+v, %v", facilities, err)
	}
}

func TestPGOrchardsCyclesAndLighting(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	check(t, store.SaveGrowingArea(ctx, "BT", GrowingArea{Code: "P1", ValidFrom: day("2026-01-01"), ValidTo: day("2027-01-01")}))
	puc, _, _ := store.GetGrowingArea(ctx, "BT", "P1")
	check(t, store.SaveOrchard(ctx, "BT", Orchard{Code: "A", Name: "Vườn A", PillarCount: 1200, Variety: "white", PlantedYear: 2020, PUCID: puc.ID}))
	orchard, found, err := store.GetOrchard(ctx, "BT", "A")
	if err != nil || !found || orchard.PUCCode != "P1" || orchard.PillarCount != 1200 {
		t.Fatalf("orchard = %+v, %v, %v", orchard, found, err)
	}
	// An orchard of another cooperative cannot name this cooperative's code: the foreign key holds the pair.
	err = store.SaveOrchard(ctx, "TC", Orchard{Code: "A", Name: "x", PillarCount: 1, Variety: "red", PlantedYear: 2020, PUCID: puc.ID})
	if err == nil {
		t.Error("an orchard of TC was saved with a growing-area code of BT")
	}
	for _, c := range []Cycle{
		{OrchardID: orchard.ID, CycleCode: "D1", Kind: "NATURAL", BloomOn: day("2026-11-01"), ExpectedHarvestOn: day("2026-12-05"), Status: "OPEN"},
		{OrchardID: orchard.ID, CycleCode: "D2", Kind: "LIGHTING", BloomOn: day("2026-11-10"), ExpectedHarvestOn: day("2026-12-15"), Status: "OPEN"},
	} {
		check(t, store.AddCycle(ctx, "BT", c))
	}
	dup := store.AddCycle(ctx, "BT", Cycle{OrchardID: orchard.ID, CycleCode: "D1", Kind: "NATURAL", BloomOn: day("2026-11-01"), ExpectedHarvestOn: day("2026-12-05"), Status: "OPEN"})
	if !errors.Is(dup, errDuplicate) {
		t.Errorf("duplicate cycle: %v", dup)
	}
	cycles, err := store.ListCycles(ctx, "BT", orchard.ID)
	if err != nil || len(cycles) != 2 {
		t.Fatalf("cycles = %+v, %v", cycles, err)
	}
	var lighting Cycle
	for _, c := range cycles {
		if c.Kind == "LIGHTING" {
			lighting = c
		}
	}
	check(t, store.AddLighting(ctx, "BT", LightingLog{OrchardID: orchard.ID, CycleID: lighting.ID, StartedOn: day("2026-11-25"), Nights: 1,
		PillarsLit: 400, KWh: 120, CostVND: 360000, AdvancedByHTX: true, RecordedBySub: "f1"}))
	logs, err := store.ListLighting(ctx, "BT", orchard.ID, 10)
	if err != nil || len(logs) != 1 || logs[0].CycleCode != "D2" || logs[0].CostVND != 360000 || !logs[0].AdvancedByHTX {
		t.Fatalf("logs = %+v, %v", logs, err)
	}
	if ok, err := store.SetCycleStatus(ctx, "BT", orchard.ID, "D1", "CLOSED"); err != nil || !ok {
		t.Fatalf("status: %v %v", ok, err)
	}
	totals, err := store.Totals(ctx, "BT")
	if err != nil || totals.Orchards != 1 || totals.Pillars != 1200 || totals.OpenCycles != 1 {
		t.Fatalf("totals = %+v, %v", totals, err)
	}
	check(t, store.DeactivateOrchard(ctx, "BT", "A"))
	if totals, _ := store.Totals(ctx, "BT"); totals.Orchards != 0 {
		t.Errorf("a stopped orchard still counts: %+v", totals)
	}
}
