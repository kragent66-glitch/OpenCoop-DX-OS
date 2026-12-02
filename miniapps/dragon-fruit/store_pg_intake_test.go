// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"testing"
)

// pgIntakeFixture is orchard A of BT with the usual markets and grades, a VN/CN/EU fungicide and today's G1 prices.
func pgIntakeFixture(t *testing.T) (*PgStore, Orchard, Pesticide) {
	t.Helper()
	store, ctx := pgStore(t), context.Background()
	for _, m := range defaultMarkets {
		check(t, store.SaveMarket(ctx, "BT", m))
	}
	for _, g := range defaultGrades {
		check(t, store.SaveGrade(ctx, "BT", g))
	}
	check(t, store.SaveOrchard(ctx, "BT", Orchard{Code: "A", Name: "Vườn A", PillarCount: 1200, Variety: "white", PlantedYear: 2020}))
	orchard, _, err := store.GetOrchard(ctx, "BT", "A")
	check(t, err)
	check(t, store.SavePesticide(ctx, "BT", Pesticide{Name: "Anvil 5SC", ActiveIngredient: "Hexaconazole", Active: true}))
	pesticides, err := store.ListPesticides(ctx, "BT")
	check(t, err)
	p := pesticides[0]
	for market, d := range map[string]int{"VN": 7, "CN": 14, "EU": 21} {
		check(t, store.SetPHI(ctx, "BT", p.ID, market, d))
	}
	pesticides, err = store.ListPesticides(ctx, "BT") // read again, with the intervals
	check(t, err)
	p = pesticides[0]
	for _, m := range []string{"VN", "CN", "EU"} {
		check(t, store.SavePrice(ctx, "BT", Price{Date: day("2026-11-30"), Market: m, Grade: "G1", PriceVND: 25000}))
	}
	return store, orchard, p
}

func phiGate(market string) func(IntakeFacts) error {
	return func(facts IntakeFacts) error {
		if block := CheckPHI(market, day("2026-11-30"), facts.Sprays); block != nil {
			return block.gateError("A", market)
		}
		if !facts.HasPrice {
			return &GateError{Status: 409, Reason: "no_price"}
		}
		return nil
	}
}

func TestPGPesticideCatalogueReadsIntervals(t *testing.T) {
	store, _, p := pgIntakeFixture(t)
	if p.PHIs["VN"] != 7 || p.PHIs["CN"] != 14 || p.PHIs["EU"] != 21 || len(p.PHIs) != 3 || p.PHIText("US") != "" {
		t.Errorf("phis = %v", p.PHIs)
	}
	if got, _ := store.ListPesticides(context.Background(), "TC"); len(got) != 0 {
		t.Error("another cooperative sees the catalogue")
	}
}

func TestPGTicketGateAndPriceCopy(t *testing.T) {
	store, orchard, p := pgIntakeFixture(t)
	ctx := context.Background()
	check(t, store.AddLog(ctx, "BT", CultivationLog{OrchardID: orchard.ID, Activity: "SPRAY", PesticideID: p.ID, PerformedOn: day("2026-11-20"), RecordedBySub: "f1"}))
	ticket := Ticket{OrchardID: orchard.ID, Market: "VN", Grade: "G1", HarvestedOn: day("2026-11-30"), WeightKg: 500, RecordedBySub: "o1"}
	saved, err := store.CreateTicket(ctx, "BT", ticket, phiGate("VN"))
	if err != nil || saved.UnitPriceVND != 25000 || saved.AmountVND != 12500000 || saved.ID == "" || saved.PHIVerifiedAt.IsZero() {
		t.Fatalf("VN ticket = %+v, %v", saved, err)
	}
	ticket.Market = "EU"
	_, err = store.CreateTicket(ctx, "BT", ticket, phiGate("EU"))
	var gate *GateError
	if !errors.As(err, &gate) || gate.Reason != "phi_waiting" {
		t.Fatalf("EU: %v", err)
	}
	tickets, err := store.ListTickets(ctx, "BT", day("2026-11-30"), 10)
	if err != nil || len(tickets) != 1 || tickets[0].OrchardCode != "A" {
		t.Fatalf("tickets = %+v, %v (a refused ticket must not be saved)", tickets, err)
	}
	check(t, store.SavePrice(ctx, "BT", Price{Date: day("2026-11-30"), Market: "VN", Grade: "G1", PriceVND: 30000}))
	again, _, _ := store.GetTicket(ctx, "BT", saved.ID)
	if again.UnitPriceVND != 25000 {
		t.Errorf("the ticket followed the price list: %d", again.UnitPriceVND)
	}
	if ok, err := store.VoidTicket(ctx, "BT", saved.ID, "Cân nhầm"); err != nil || !ok {
		t.Fatalf("void: %v %v", ok, err)
	}
	if count, kg, err := store.IntakeTotals(ctx, "BT", day("2026-11-30")); err != nil || count != 0 || kg != 0 {
		t.Errorf("totals = %d %v %v", count, kg, err)
	}
}

func TestPGCorrectionReplacesTheSprayAndTheLogIsAppendOnly(t *testing.T) {
	store, orchard, p := pgIntakeFixture(t)
	ctx := context.Background()
	check(t, store.AddLog(ctx, "BT", CultivationLog{OrchardID: orchard.ID, Activity: "SPRAY", PesticideID: p.ID, PerformedOn: day("2026-11-28"), RecordedBySub: "f1"}))
	logs, err := store.ListLogs(ctx, "BT", orchard.ID, 10)
	check(t, err)
	wrong := logs[0]
	ticket := Ticket{OrchardID: orchard.ID, Market: "VN", Grade: "G1", HarvestedOn: day("2026-11-30"), WeightKg: 10, RecordedBySub: "o1"}
	if _, err := store.CreateTicket(ctx, "BT", ticket, phiGate("VN")); err == nil {
		t.Fatal("2 days after the spray, VN was taken")
	}
	check(t, store.AddLog(ctx, "BT", CultivationLog{OrchardID: orchard.ID, Activity: "SPRAY", PesticideID: p.ID, PerformedOn: day("2026-11-10"), RecordedBySub: "f1", CorrectsID: wrong.ID}))
	if _, err := store.CreateTicket(ctx, "BT", ticket, phiGate("VN")); err != nil {
		t.Fatalf("after the correction: %v", err)
	}
	again := store.AddLog(ctx, "BT", CultivationLog{OrchardID: orchard.ID, Activity: "WATER", PerformedOn: day("2026-11-10"), RecordedBySub: "f1", CorrectsID: wrong.ID})
	if !errors.Is(again, errAlreadyCorrected) {
		t.Errorf("a second correction: %v", again)
	}
	got, found, err := store.GetLog(ctx, "BT", wrong.ID)
	if err != nil || !found || !got.Corrected || got.PesticideName != "Anvil 5SC" || got.OrchardCode != "A" {
		t.Errorf("log = %+v, %v, %v", got, found, err)
	}
	if _, err := store.pool.Exec(ctx, `UPDATE cultivation_logs SET dose_text = 'x' WHERE htx_code = 'BT'`); err == nil {
		t.Error("the log accepted an UPDATE")
	}
	if _, err := store.pool.Exec(ctx, `DELETE FROM cultivation_logs WHERE htx_code = 'BT'`); err == nil {
		t.Error("the log accepted a DELETE")
	}
	// A spray needs a product and a product only goes with a spray.
	if err := store.AddLog(ctx, "BT", CultivationLog{OrchardID: orchard.ID, Activity: "SPRAY", PerformedOn: day("2026-11-10"), RecordedBySub: "f1"}); err == nil {
		t.Error("a spray without a product was saved")
	}
}

func TestPGStoppedOrchardTakesNoTicketOrLog(t *testing.T) {
	store, orchard, _ := pgIntakeFixture(t)
	ctx := context.Background()
	check(t, store.DeactivateOrchard(ctx, "BT", "A"))
	ticket := Ticket{OrchardID: orchard.ID, Market: "VN", Grade: "G1", HarvestedOn: day("2026-11-30"), WeightKg: 10, RecordedBySub: "o1"}
	if _, err := store.CreateTicket(ctx, "BT", ticket, phiGate("VN")); !errors.Is(err, errNotFound) {
		t.Errorf("ticket: %v", err)
	}
	if err := store.AddLog(ctx, "BT", CultivationLog{OrchardID: orchard.ID, Activity: "WATER", PerformedOn: day("2026-11-10"), RecordedBySub: "f1"}); !errors.Is(err, errNotFound) {
		t.Errorf("log: %v", err)
	}
	// The orchard of another cooperative is not this one's to lock.
	if _, err := store.CreateTicket(ctx, "TC", ticket, phiGate("VN")); !errors.Is(err, errNotFound) {
		t.Errorf("TC ticket: %v", err)
	}
}

func TestPGIntakeWeightIsHalfOpenAndPerCooperative(t *testing.T) {
	store, orchard, _ := pgIntakeFixture(t)
	ctx := context.Background()
	if kg, err := store.IntakeWeight(ctx, "BT", day("2026-10-01"), day("2027-01-01")); err != nil || kg != nil {
		t.Fatalf("no rows = %v, %v", kg, err)
	}
	for on, kg := range map[string]float64{"2026-09-30": 1000, "2026-10-01": 100, "2026-12-31": 20, "2027-01-01": 1000} {
		_, err := store.CreateTicket(ctx, "BT", Ticket{OrchardID: orchard.ID, Market: "VN", Grade: "G1", HarvestedOn: day(on), WeightKg: kg, RecordedBySub: "o1"},
			func(IntakeFacts) error { return nil })
		check(t, err)
	}
	if kg, err := store.IntakeWeight(ctx, "BT", day("2026-10-01"), day("2027-01-01")); err != nil || kg == nil || *kg != 120 {
		t.Errorf("Q4 = %v, %v", kg, err)
	}
	if kg, _ := store.IntakeWeight(ctx, "TC", day("2026-10-01"), day("2027-01-01")); kg != nil {
		t.Errorf("another cooperative = %v", *kg)
	}
}
