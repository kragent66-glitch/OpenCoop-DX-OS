// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"os"
	"regexp"
	"strings"
	"testing"
)

func TestSeedAddsTheDemoOnceWhateverTheDay(t *testing.T) {
	ctx, store := context.Background(), newFakeStore()
	counts, err := store.Seed(ctx, "LN", "2026-12-01")
	if err != nil || counts != (SeedCounts{Blocks: 4, Sprays: 4, Lots: 2, Batches: 1}) {
		t.Fatalf("first run = %+v, %v", counts, err)
	}
	if got := counts.Line("LN"); got != "seed-demo LN: blocks=4 sprays=4 lots=2 batches=1" {
		t.Errorf("line = %q", got)
	}
	// Review Focus 5: the data follows the run date, so a rerun on another day must add nothing.
	for _, day := range []string{"2026-12-01", "2026-12-04", "2027-01-15"} {
		again, err := store.Seed(ctx, "LN", day)
		if err != nil || again != (SeedCounts{}) || again.Line("LN") != "seed-demo LN: nothing added" {
			t.Errorf("rerun on %s = %+v, %v", day, again, err)
		}
	}
	if blocks, _ := store.Blocks(ctx, "LN"); len(blocks) != 4 {
		t.Errorf("%d blocks", len(blocks))
	}
	if other, _ := store.Blocks(ctx, "OTHER"); len(other) != 0 {
		t.Errorf("another cooperative got %d blocks", len(other))
	}
}

func TestSeededDataGivesTheLockCaseAndTheReminderCase(t *testing.T) {
	ctx, store, today := context.Background(), newFakeStore(), "2026-12-01"
	if _, err := store.Seed(ctx, "LN", today); err != nil {
		t.Fatal(err)
	}
	sprays, _ := store.Sprays(ctx, "LN", "", 10)
	byBlock := map[string][]Spray{}
	for _, s := range sprays {
		byBlock[s.BlockCode] = append(byBlock[s.BlockCode], s)
	}
	for block, want := range map[string]string{"B1": addDays(today, -6), "B2": addDays(today, 11), "B3": addDays(today, -3), "B4": addDays(today, 1)} {
		if len(byBlock[block]) != 1 || byBlock[block][0].PhiUntil != want {
			t.Errorf("%s: sprays %+v, want phi_until %s", block, byBlock[block], want)
		}
	}
	lots, _ := store.Lots(ctx, "LN", 10)
	if len(lots) != 2 {
		t.Fatalf("lots = %+v", lots)
	}
	for _, l := range lots {
		if ok, _, _ := phiClearOn(byBlock[l.BlockCode], l.HarvestedOn); !ok || l.PhiBreach || l.ExportBatchCode == "" || l.PUC == "" || l.GlobalGAP == "" {
			t.Errorf("seeded lot %+v does not pass the gate or is not in the batch", l)
		}
	}
	if ok, until, product := phiClearOn(byBlock["B2"], today); ok || until != addDays(today, 11) || product != "Azoxystrobin" {
		t.Errorf("B2 must stay blocked: %v %s %s", ok, until, product)
	}
	batches, _ := store.Batches(ctx, "LN")
	if len(batches) != 1 || batches[0].Market != "US" || batches[0].Status != "OPEN" || batches[0].Irradiation != nil {
		t.Errorf("batches = %+v", batches)
	}
	blocks, _ := store.Blocks(ctx, "LN")
	if blocks[0].HouseholdUserID != demoFarmerSub || blocks[1].HouseholdUserID != demoFarmerSub || blocks[2].HouseholdUserID != "" {
		t.Errorf("blocks = %+v", blocks)
	}
}

// The manifest keeps the two actions out of auto-run and out of batches: food safety, risk medium.
func TestManifestDeclaresTheActionsAsFoodSafetyMedium(t *testing.T) {
	data, err := os.ReadFile("app.yaml")
	if err != nil {
		t.Fatal(err)
	}
	parts := regexp.MustCompile(`(?m)^    - name: `).Split(string(data), -1)
	found := map[string]bool{}
	for _, part := range parts[1:] {
		name := strings.TrimSpace(strings.SplitN(part, "\n", 2)[0])
		found[name] = true
		for _, want := range []string{"food_safety: true", "risk: medium", "money: false"} {
			if !strings.Contains(part, want) {
				t.Errorf("action %s lacks %q", name, want)
			}
		}
	}
	if !found["record_harvest_lot"] || !found["notify_phi_ending"] || len(found) != 2 {
		t.Errorf("actions = %v", found)
	}
	for _, want := range []string{"checks_path: /agent/checks", "name: phi-watch", "every_minutes: 1440", "id: overview", "checks: [phi_clear]", "origins: [user]", "max: 10000"} {
		if !strings.Contains(string(data), want) {
			t.Errorf("app.yaml lacks %q", want)
		}
	}
}

// M-3: the data is the demo of LN (its household ids and the account of farmer_ln); any other code is refused with a clear message.
func TestSeedDemoRefusesAnyCooperativeButLN(t *testing.T) {
	if err := checkSeedHtx("LN"); err != nil {
		t.Errorf("LN refused: %v", err)
	}
	for _, htx := range []string{"TC", "ST", "BT", "ln", "", "X Y"} {
		if err := checkSeedHtx(htx); err == nil || !strings.Contains(err.Error(), "LN") {
			t.Errorf("%q: err = %v", htx, err)
		}
	}
}

// M-6: the preview shows the day as dd/mm/yyyy, through a label next to the ISO one.
func TestManifestPreviewUsesTheDayLabelInVietnameseForm(t *testing.T) {
	data, _ := os.ReadFile("app.yaml")
	if !strings.Contains(string(data), "ngày {phi_until_vi}") || strings.Contains(string(data), "ngày {phi_until}") {
		t.Error("preview_vi of notify_phi_ending does not use {phi_until_vi}")
	}
}
