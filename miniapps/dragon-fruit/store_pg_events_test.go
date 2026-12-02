// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"strings"
	"testing"
)

// The events of part 5 on PostgreSQL: written with the ticket, the void and the advance, one per subject, and kept
// unsent until marked.
func TestPGEventsAreWrittenWithWhatTheyAnnounce(t *testing.T) {
	store, orchard, _ := pgIntakeFixture(t)
	ctx := context.Background()
	pass := func(IntakeFacts) error { return nil }
	ticket, err := store.CreateTicket(ctx, "BT", Ticket{OrchardID: orchard.ID, HouseholdID: "hh-1", Market: "VN", Grade: "G1",
		HarvestedOn: day("2026-11-30"), WeightKg: 100, RecordedBySub: "o1"}, pass)
	check(t, err)
	refuse := func(IntakeFacts) error { return &GateError{Status: 409} }
	if _, err := store.CreateTicket(ctx, "BT", Ticket{OrchardID: orchard.ID, Market: "VN", Grade: "G1", HarvestedOn: day("2026-11-30"),
		WeightKg: 1, RecordedBySub: "o1"}, refuse); err == nil {
		t.Fatal("the gate's refusal was ignored")
	}
	ok, err := store.VoidTicket(ctx, "BT", ticket.ID, "Cân nhầm")
	if err != nil || !ok {
		t.Fatalf("void: %v %v", ok, err)
	}
	if ok, _ := store.VoidTicket(ctx, "BT", ticket.ID, "lần nữa"); ok {
		t.Error("a ticket was voided twice")
	}
	cycles, err := store.ListCycles(ctx, "BT", orchard.ID)
	check(t, err)
	if len(cycles) == 0 {
		check(t, store.AddCycle(ctx, "BT", Cycle{OrchardID: orchard.ID, CycleCode: "D2", Kind: "LIGHTING", BloomOn: day("2026-11-10"),
			ExpectedHarvestOn: day("2026-12-15"), Status: "OPEN"}))
		cycles, _ = store.ListCycles(ctx, "BT", orchard.ID)
	}
	for _, advanced := range []bool{false, true} {
		check(t, store.AddLighting(ctx, "BT", LightingLog{OrchardID: orchard.ID, CycleID: cycles[0].ID, HouseholdID: "hh-1",
			StartedOn: day("2026-11-25"), Nights: 2, PillarsLit: 100, KWh: 40, CostVND: 120000, AdvancedByHTX: advanced, RecordedBySub: "o1"}))
	}
	events, err := store.UnsentEvents(ctx, "BT", 10)
	if err != nil || len(events) != 3 {
		t.Fatalf("events = %+v, %v (the ticket, its void and the one advance)", events, err)
	}
	topics := map[string]OutEvent{}
	for _, e := range events {
		topics[e.Topic] = e
	}
	confirmed := topics[topicIntakeConfirmed]
	if confirmed.Subject != "ticket:"+ticket.ID+":confirmed" || confirmed.Payload["household_id"] != "hh-1" || confirmed.Payload["weight_kg"] != 100.0 {
		t.Errorf("confirmed = %+v", confirmed)
	}
	if topics[topicIntakeVoided].Subject != "ticket:"+ticket.ID+":voided" || topics[topicLightingAdvanced].Payload["kwh_consumed"] != 40.0 || !strings.HasSuffix(topics[topicLightingAdvanced].Subject, ":advanced") {
		t.Errorf("events = %+v", topics)
	}
	if others, _ := store.UnsentEvents(ctx, "TC", 10); len(others) != 0 {
		t.Error("another cooperative sees the events")
	}
	check(t, store.MarkEventFailed(ctx, "BT", confirmed.ID, "502"))
	check(t, store.MarkEventSent(ctx, "BT", topics[topicIntakeVoided].ID, 77))
	events, _ = store.UnsentEvents(ctx, "BT", 10)
	if len(events) != 2 || events[0].ID != confirmed.ID || events[0].Attempts != 1 {
		t.Errorf("after marks: %+v (oldest first, the sent one gone)", events)
	}
	for i := 1; i < maxEventAttempts; i++ {
		check(t, store.MarkEventFailed(ctx, "BT", confirmed.ID, "502"))
	}
	if n, err := store.StuckEvents(ctx, "BT"); err != nil || n != 1 {
		t.Errorf("stuck = %d, %v", n, err)
	}
}

// The rows the internal reads answer: the price and amount stored with the ticket, the household of the orchard for a
// lighting log, and nothing across cooperatives.
func TestPGReadsAnswerWhatWasStored(t *testing.T) {
	store, orchard, _ := pgIntakeFixture(t)
	ctx := context.Background()
	pass := func(IntakeFacts) error { return nil }
	ticket, err := store.CreateTicket(ctx, "BT", Ticket{OrchardID: orchard.ID, HouseholdID: "hh-1", Market: "VN", Grade: "G1",
		HarvestedOn: day("2026-11-30"), WeightKg: 100, RecordedBySub: "o1"}, pass)
	check(t, err)
	check(t, store.SavePrice(ctx, "BT", Price{Date: day("2026-11-30"), Market: "VN", Grade: "G1", PriceVND: 99000})) // after the weighing
	got, found, err := store.GetTicket(ctx, "BT", ticket.ID)
	if err != nil || !found || got.UnitPriceVND != 25000 || got.AmountVND != 2500000 {
		t.Fatalf("ticket = %+v %v %v", got, found, err)
	}
	if _, found, _ := store.GetTicket(ctx, "OT", ticket.ID); found {
		t.Error("another cooperative read the ticket")
	}
	check(t, store.SaveOrchard(ctx, "BT", Orchard{Code: "A", Name: "Vườn A", HouseholdID: "hh-9", PillarCount: 1200, Variety: "white", PlantedYear: 2020}))
	orchard, _, _ = store.GetOrchard(ctx, "BT", "A")
	check(t, store.AddCycle(ctx, "BT", Cycle{OrchardID: orchard.ID, CycleCode: "D2", Kind: "LIGHTING", BloomOn: day("2026-11-10"),
		ExpectedHarvestOn: day("2026-12-15"), Status: "OPEN"}))
	cycles, _ := store.ListCycles(ctx, "BT", orchard.ID)
	check(t, store.AddLighting(ctx, "BT", LightingLog{OrchardID: orchard.ID, CycleID: cycles[0].ID, StartedOn: day("2026-11-25"), Nights: 2,
		PillarsLit: 100, KWh: 40, CostVND: 120000, AdvancedByHTX: true, RecordedBySub: "o1"}))
	logs, _ := store.ListLighting(ctx, "BT", orchard.ID, 10)
	l, found, err := store.GetLighting(ctx, "BT", logs[0].ID)
	if err != nil || !found || l.HouseholdID != "hh-9" || l.CostVND != 120000 || l.KWh != 40 || !l.AdvancedByHTX {
		t.Fatalf("lighting = %+v %v %v", l, found, err)
	}
	if _, found, _ := store.GetLighting(ctx, "OT", logs[0].ID); found {
		t.Error("another cooperative read the lighting log")
	}
}
