// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"testing"
)

// The demo seed on PostgreSQL, then the scene of spec section 5 and the worker's reads on it.
func TestPGSeedDemoAndTheWorkersReads(t *testing.T) {
	store, ctx, core := pgStore(t), context.Background(), &fakeCore{}
	summary, err := seedDemo(ctx, store, core, "BT", testNow)
	if err != nil {
		t.Fatal(err)
	}
	if again, err := seedDemo(ctx, store, core, "BT", testNow); err != nil || again == summary {
		t.Fatalf("second run: %q, %v", again, err)
	}
	orchards, err := store.ListOrchards(ctx, "BT")
	if err != nil || len(orchards) != 4 || orchards[0].PUCCode != "BT-HTN-001" || orchards[2].PUCCode != "BT-HTN-002" {
		t.Fatalf("orchards = %+v, %v", orchards, err)
	}
	a := orchards[0]
	gate := func(market string) func(IntakeFacts) error {
		return func(facts IntakeFacts) error {
			if block := CheckPHI(market, day("2026-11-30"), facts.Sprays); block != nil {
				return block.gateError("A", market)
			}
			return nil
		}
	}
	ticket := Ticket{OrchardID: a.ID, Market: "VN", Grade: "G1", HarvestedOn: day("2026-11-30"), WeightKg: 100, RecordedBySub: "o1"}
	if saved, err := store.CreateTicket(ctx, "BT", ticket, gate("VN")); err != nil || saved.UnitPriceVND != 22000 {
		t.Fatalf("VN: %+v, %v", saved, err)
	}
	ticket.Market = "EU"
	var refused *GateError
	if _, err := store.CreateTicket(ctx, "BT", ticket, gate("EU")); !errors.As(err, &refused) {
		t.Fatalf("EU: %v", err)
	}
	soon, err := store.HarvestSoon(ctx, "BT", day("2026-11-30"), day("2026-12-07"))
	if err != nil || len(soon) != 3 { // A (in 5 days), B (in 3 days), C (harvesting today); A's lighting cycle is later
		t.Fatalf("harvest soon = %+v, %v", soon, err)
	}
	sprays, err := store.SprayFacts(ctx, "BT", a.ID, "EU", day("2026-11-30"))
	if err != nil || len(sprays) != 1 || sprays[0].PHIDays == nil || *sprays[0].PHIDays != 21 {
		t.Fatalf("sprays = %+v, %v", sprays, err)
	}
	rooms, err := store.ListColdRooms(ctx, "BT")
	if err != nil || len(rooms) != 1 || rooms[0].Code != "KL-01" || rooms[0].MinTempC != 5 || rooms[0].MaxTempC != 8 {
		t.Fatalf("rooms = %+v, %v", rooms, err)
	}
	check(t, store.DeactivateColdRoom(ctx, "BT", "KL-01"))
	if room, _, _ := store.GetColdRoom(ctx, "BT", "KL-01"); room.Active {
		t.Error("the room is still active")
	}
	first, err := store.ClaimAlert(ctx, "BT", "cold:KL-01", day("2026-11-30"))
	second, _ := store.ClaimAlert(ctx, "BT", "cold:KL-01", day("2026-11-30"))
	next, _ := store.ClaimAlert(ctx, "BT", "cold:KL-01", day("2026-12-01"))
	if err != nil || !first || second || !next {
		t.Errorf("claims = %v %v %v, %v", first, second, next, err)
	}
	check(t, store.SaveFacility(ctx, "BT", Facility{Code: "OLD", Name: "Cũ", ValidTo: day("2026-12-10")}))
	codes, err := store.ExpiringCodes(ctx, "BT", day("2026-11-30"), day("2026-12-30"))
	if err != nil || len(codes) != 1 || codes[0].Kind != "phc" || codes[0].Code != "OLD" {
		t.Errorf("expiring = %+v, %v", codes, err)
	}
	if has, err := store.HasData(ctx, "TC"); err != nil || has {
		t.Errorf("TC has data: %v %v", has, err)
	}
}
