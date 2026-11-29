// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"strings"
	"testing"
)

func TestSeedDemoFillsOneCooperativeAndIsIdempotent(t *testing.T) {
	store, core := newFakeStore(), &fakeCore{}
	ctx := context.Background()

	summary, err := seedDemo(ctx, store, core, "ST", testNow)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(summary, "\n") || !strings.Contains(summary, "ponds=3") || !strings.Contains(summary, "feedings=42") || !strings.Contains(summary, "harvests=2") {
		t.Errorf("summary = %q, want one line with 3 ponds, 42 feedings and 2 harvests", summary)
	}
	if len(store.ponds["ST"]) != 3 || len(store.feedings["ST"]) != 42 || len(store.harvests["ST"]) != 2 {
		t.Errorf("store = %d ponds, %d feedings, %d harvests", len(store.ponds["ST"]), len(store.feedings["ST"]), len(store.harvests["ST"]))
	}
	for _, code := range []string{"A1", "A2", "B1"} {
		if _, ok := store.ponds["ST"][code]; !ok {
			t.Errorf("pond %s missing", code)
		}
	}
	// Ponds go through the core in app mode, and so does the audit event of each lot.
	if len(core.registered) != 3 || core.registered[0] != "app:A1" {
		t.Errorf("registered = %v", core.registered)
	}
	if len(core.audits) != 2 || core.audits[0].who.Htx != "ST" || core.audits[0].who.Authorization != "" {
		t.Errorf("audits = %+v", core.audits)
	}
	// Feedings cover the last 14 days, none in the future.
	oldest, newest := store.feedings["ST"][0].FedOn, store.feedings["ST"][0].FedOn
	for _, f := range store.feedings["ST"] {
		if f.FedOn.Before(oldest) {
			oldest = f.FedOn
		}
		if f.FedOn.After(newest) {
			newest = f.FedOn
		}
	}
	if !newest.Equal(day(2026, 11, 30)) || !oldest.Equal(day(2026, 11, 17)) {
		t.Errorf("feedings span %v to %v", oldest, newest)
	}

	// A second run changes nothing and says so.
	again, err := seedDemo(ctx, store, core, "ST", testNow)
	if err != nil {
		t.Fatal(err)
	}
	if len(store.ponds["ST"]) != 3 || len(store.feedings["ST"]) != 42 || len(store.harvests["ST"]) != 2 || len(core.audits) != 2 {
		t.Errorf("second run changed data: %d feedings, %d harvests, %d audits", len(store.feedings["ST"]), len(store.harvests["ST"]), len(core.audits))
	}
	if !strings.Contains(again, "already") || strings.Contains(again, "\n") {
		t.Errorf("second summary = %q", again)
	}
}

func TestSeedDemoRefusesABadCooperativeCode(t *testing.T) {
	for _, htx := range []string{"", "st", "S T", "A234567890123456789012", "../x"} {
		if _, err := seedDemo(context.Background(), newFakeStore(), &fakeCore{}, htx, testNow); err == nil {
			t.Errorf("%q: want an error", htx)
		}
	}
}
