// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"strings"
	"testing"
)

// pgPackingFixture is the BT scene on PostgreSQL: A on BT-HTN-001 (CN, EU), C on BT-HTN-002 (VN), a CN/EU facility,
// an Anvil spray on A, and tickets A/CN 300 kg, C/CN 100 kg and C/VN 400 kg weighed on 30 November.
func pgPackingFixture(t *testing.T) (*PgStore, map[string]string, Facility) {
	t.Helper()
	store, orchard, p := pgIntakeFixture(t)
	ctx := context.Background()
	check(t, store.SaveGrowingArea(ctx, "BT", GrowingArea{Code: "BT-HTN-001", AllowedMarkets: []string{"CN", "EU"}, ValidFrom: day("2026-01-01"), ValidTo: day("2027-12-31")}))
	check(t, store.SaveGrowingArea(ctx, "BT", GrowingArea{Code: "BT-HTN-002", AllowedMarkets: []string{"VN"}, ValidFrom: day("2026-01-01"), ValidTo: day("2027-12-31")}))
	a1, _, _ := store.GetGrowingArea(ctx, "BT", "BT-HTN-001")
	a2, _, _ := store.GetGrowingArea(ctx, "BT", "BT-HTN-002")
	orchard.PUCID = a1.ID
	orchard.HouseholdID = "hh-A"
	check(t, store.SaveOrchard(ctx, "BT", orchard))
	check(t, store.SaveOrchard(ctx, "BT", Orchard{Code: "C", Name: "Vườn C", HouseholdID: "hh-C", PillarCount: 1000, Variety: "white", PlantedYear: 2020, PUCID: a2.ID}))
	c, _, _ := store.GetOrchard(ctx, "BT", "C")
	check(t, store.SaveFacility(ctx, "BT", Facility{Code: "BT-PHC-01", Name: "Nhà đóng gói", AllowedMarkets: []string{"CN", "EU"}, ValidTo: day("2027-06-30")}))
	facility, _, _ := store.GetFacility(ctx, "BT", "BT-PHC-01")
	check(t, store.AddLog(ctx, "BT", CultivationLog{OrchardID: orchard.ID, Activity: "SPRAY", PesticideID: p.ID, PerformedOn: day("2026-11-01"), RecordedBySub: "f1", RecordedByName: "Người phun"}))
	ids := map[string]string{}
	for _, tk := range []struct {
		key, orchardID, market string
		kg                     float64
	}{{"A/CN", orchard.ID, "CN", 300}, {"C/CN", c.ID, "CN", 100}, {"C/VN", c.ID, "VN", 400}} {
		saved, err := store.CreateTicket(ctx, "BT", Ticket{OrchardID: tk.orchardID, Market: tk.market, Grade: "G1", HarvestedOn: day("2026-11-30"),
			WeightKg: tk.kg, RecordedBySub: "o1"}, func(IntakeFacts) error { return nil })
		check(t, err)
		ids[tk.key] = saved.ID
	}
	return store, ids, facility
}

func batchGate(market string, kgOut float64, facilityID string) func([]Ticket, map[string]bool, Settings) (Batch, error) {
	return func(tickets []Ticket, packed map[string]bool, settings Settings) (Batch, error) {
		if gate := CheckSegregation(market, tickets, packed); gate != nil {
			return Batch{}, gate
		}
		kgIn := 0.0
		for _, tk := range tickets {
			kgIn += tk.WeightKg
		}
		pct, _, gate := MassBalance(kgIn, kgOut, settings.ShrinkageThresholdPct, "lý do")
		if gate != nil {
			return Batch{}, gate
		}
		return Batch{FacilityID: facilityID, Market: market, PackedOn: day("2026-11-30"), KgIn: kgIn, KgOut: kgOut, BoxCount: 30, ShrinkagePct: pct, CreatedBySub: "o1"}, nil
	}
}

func TestPGBatchesKeepTicketsFixed(t *testing.T) {
	store, ids, facility := pgPackingFixture(t)
	ctx := context.Background()
	if settings, err := store.GetSettings(ctx, "BT"); err != nil || settings.ShrinkageThresholdPct != 8 {
		t.Fatalf("default settings = %+v, %v", settings, err)
	}
	_, err := store.CreateBatch(ctx, "BT", []string{ids["A/CN"], ids["C/VN"]}, batchGate("CN", 650, facility.ID))
	var gate *GateError
	if !errors.As(err, &gate) || gate.Reason != "segregation" {
		t.Fatalf("mixed batch: %v", err)
	}
	b, err := store.CreateBatch(ctx, "BT", []string{ids["A/CN"], ids["C/CN"]}, batchGate("CN", 380, facility.ID))
	if err != nil || b.KgIn != 400 || b.TicketCount != 2 || b.ID == "" {
		t.Fatalf("batch = %+v, %v", b, err)
	}
	if _, err := store.CreateBatch(ctx, "BT", []string{ids["A/CN"]}, batchGate("CN", 100, facility.ID)); !errors.As(err, &gate) || gate.Reason != "packed" {
		t.Errorf("a packed ticket again: %v", err)
	}
	if _, err := store.VoidTicket(ctx, "BT", ids["A/CN"], "thử"); !errors.Is(err, errTicketPacked) {
		t.Errorf("void of a packed ticket: %v", err)
	}
	if ok, err := store.VoidTicket(ctx, "BT", ids["C/VN"], "Cân nhầm"); err != nil || !ok {
		t.Errorf("void of a loose ticket: %v %v", ok, err)
	}
	if _, err := store.pool.Exec(ctx, `UPDATE packing_batches SET kg_out = 1 WHERE htx_code = 'BT'`); err == nil {
		t.Error("a batch was changed")
	}
	if _, err := store.pool.Exec(ctx, `DELETE FROM batch_tickets WHERE htx_code = 'BT'`); err == nil {
		t.Error("a batch lost its tickets")
	}
	open, err := store.OpenTickets(ctx, "BT", 10)
	if err != nil || len(open) != 0 {
		t.Errorf("open tickets = %+v, %v (packed and voided ones are not open)", open, err)
	}
	batches, err := store.ListBatches(ctx, "BT", 10)
	if err != nil || len(batches) != 1 || batches[0].FacilityCode != "BT-PHC-01" || batches[0].TicketCount != 2 {
		t.Errorf("batches = %+v, %v", batches, err)
	}
	if _, err := store.CreateBatch(ctx, "TC", []string{ids["C/VN"]}, batchGate("VN", 100, "")); !errors.Is(err, errNotFound) {
		t.Errorf("another cooperative's ticket: %v", err)
	}
}

func lotGate(facts LotFacts) error {
	if facts.Lotted {
		return &GateError{Status: 409, Reason: "lotted"}
	}
	if gate := CheckExportCodes(facts, day("2026-11-30")); gate != nil {
		return gate
	}
	return nil
}

func TestPGLotGateNumberingAndTrace(t *testing.T) {
	store, ids, facility := pgPackingFixture(t)
	ctx := context.Background()
	mixed, err := store.CreateBatch(ctx, "BT", []string{ids["A/CN"], ids["C/CN"]}, batchGate("CN", 380, facility.ID))
	check(t, err)
	recorded := 0
	record := func(ExportLot) error { recorded++; return nil }
	token := func() string { s, _ := newQRToken(); return s }
	_, err = store.CreateLot(ctx, "BT", ExportLot{BatchID: mixed.ID, QRToken: token(), CreatedBySub: "m1", CreatedAt: testNow}, lotGate, record)
	var gate *GateError
	if !errors.As(err, &gate) || !strings.Contains(gate.Message, "vườn C") || strings.Contains(gate.Message, "vườn A") || recorded != 0 {
		t.Fatalf("lot of A and C to CN: %v (recorded %d)", err, recorded)
	}
	// The VN batch of C ships: the domestic market asks for no code.
	vn, err := store.CreateBatch(ctx, "BT", []string{ids["C/VN"]}, batchGate("VN", 390, ""))
	check(t, err)
	first, err := store.CreateLot(ctx, "BT", ExportLot{BatchID: vn.ID, QRToken: token(), CreatedBySub: "m1", CreatedAt: testNow}, lotGate, record)
	if err != nil || first.LotCode != "DF-BT-20261130-1" || first.Market != "VN" || len(first.PUCCodes) != 1 || first.PUCCodes[0] != "BT-HTN-002" || recorded != 1 {
		t.Fatalf("first lot = %+v, %v", first, err)
	}
	if _, err := store.CreateLot(ctx, "BT", ExportLot{BatchID: vn.ID, QRToken: token(), CreatedBySub: "m1", CreatedAt: testNow}, lotGate, record); err == nil {
		t.Error("a batch got a second lot")
	}
	// A lot whose audit event fails is not saved, and its number is not used up.
	_, err = store.CreateLot(ctx, "BT", ExportLot{BatchID: mixed.ID, QRToken: token(), CreatedBySub: "m1", CreatedAt: testNow},
		func(LotFacts) error { return nil }, func(ExportLot) error { return errors.New("audit down") })
	if err == nil || err.Error() != "audit down" {
		t.Fatalf("failed record: %v", err)
	}
	second, err := store.CreateLot(ctx, "BT", ExportLot{BatchID: mixed.ID, QRToken: token(), ColdRoomCode: "KL-01", CreatedBySub: "m1", CreatedAt: testNow},
		func(LotFacts) error { return nil }, record)
	if err != nil || second.LotCode != "DF-BT-20261130-2" || second.PHCCode != "BT-PHC-01" || strings.Join(second.PUCCodes, ",") != "BT-HTN-001,BT-HTN-002" {
		t.Fatalf("second lot = %+v, %v", second, err)
	}
	got, found, err := store.GetLotByToken(ctx, "BT", second.QRToken)
	if err != nil || !found || got.LotCode != second.LotCode || got.KgOut != 380 || got.BoxCount != 30 {
		t.Fatalf("by token = %+v, %v, %v", got, found, err)
	}
	if _, found, _ := store.GetLotByToken(ctx, "TC", second.QRToken); found {
		t.Error("another cooperative reads the lot")
	}
	trace, err := store.Trace(ctx, "BT", got)
	if err != nil || trace.Orchards != 2 || !trace.HarvestFrom.Equal(day("2026-11-30")) || len(trace.Sprays) != 1 ||
		trace.Sprays[0].Ingredient != "Hexaconazole" || trace.Sprays[0].PHIDays == nil || *trace.Sprays[0].PHIDays != 14 ||
		len(trace.PUCs) != 2 || trace.Facility.Code != "BT-PHC-01" {
		t.Fatalf("trace = %+v, %v", trace, err)
	}
	if _, err := store.pool.Exec(ctx, `UPDATE export_lots SET cold_room_code = 'x' WHERE htx_code = 'BT'`); err == nil {
		t.Error("a lot was changed")
	}
	lots, err := store.ListLots(ctx, "BT", 10)
	if err != nil || len(lots) != 2 {
		t.Errorf("lots = %d, %v", len(lots), err)
	}
}
