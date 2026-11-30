// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

// lotsFixture is the BT scene: orchards A and B on BT-HTN-001 (CN, EU), C on BT-HTN-002 (VN only), a CN/EU facility,
// and tickets weighed today: A for CN (300 kg), B for CN (200 kg), C for VN (400 kg) and C for CN (100 kg).
func lotsFixture(t *testing.T) (*Server, *fakeStore, *fakeCore) {
	t.Helper()
	server, store, core := newTestServer(t)
	seedMarkets(store, "BT")
	for _, g := range defaultGrades {
		_ = store.SaveGrade(bg, "BT", g)
	}
	_ = store.SaveGrowingArea(bg, "BT", GrowingArea{Code: "BT-HTN-001", AllowedMarkets: []string{"CN", "EU"}, ValidFrom: day("2026-01-01"), ValidTo: day("2027-12-31")})
	_ = store.SaveGrowingArea(bg, "BT", GrowingArea{Code: "BT-HTN-002", AllowedMarkets: []string{"VN"}, ValidFrom: day("2026-01-01"), ValidTo: day("2027-12-31")})
	_ = store.SaveFacility(bg, "BT", Facility{Code: "BT-PHC-01", Name: "Nhà đóng gói", AllowedMarkets: []string{"CN", "EU"}, ValidTo: day("2027-06-30")})
	_ = store.SaveColdRoom(bg, "BT", ColdRoom{Code: "KL-01", Name: "Kho lạnh 1", MinTempC: 5, MaxTempC: 8})
	for code, puc := range map[string]string{"A": "BT-HTN-001", "B": "BT-HTN-001", "C": "BT-HTN-002"} {
		_ = store.SaveOrchard(bg, "BT", Orchard{Code: code, Name: "Vườn " + code, HouseholdID: "hh-" + code, PillarCount: 1000, Variety: "white",
			PlantedYear: 2020, PUCID: store.areas["BT"][puc].ID})
	}
	for _, m := range []string{"VN", "CN"} {
		_ = store.SavePrice(bg, "BT", Price{Date: day("2026-11-30"), Market: m, Grade: "G1", PriceVND: 31000})
	}
	for _, tk := range []struct {
		orchard, market string
		kg              string
	}{{"A", "CN", "300"}, {"B", "CN", "200"}, {"C", "VN", "400"}, {"C", "CN", "100"}} {
		form := url.Values{"orchard_code": {tk.orchard}, "market_code": {tk.market}, "grade_code": {"G1"}, "harvested_on": {"2026-11-30"}, "weight_kg": {tk.kg}}
		mustStatus(t, do(server, "POST", "/intake/tickets", officer, form), http.StatusSeeOther)
	}
	return server, store, core
}

// ticketIDs are the ids of the fixture's tickets of these orchard/market pairs, such as "A/CN".
func ticketIDs(store *fakeStore, pairs ...string) []string {
	var ids []string
	for _, pair := range pairs {
		for _, tk := range store.ticketsWithBatch("BT") {
			if tk.OrchardCode+"/"+tk.Market == pair {
				ids = append(ids, tk.ID)
			}
		}
	}
	return ids
}

func batchForm(market string, kgOut string, ids []string) url.Values {
	return url.Values{"market_code": {market}, "facility_code": {"BT-PHC-01"}, "packed_on": {"2026-11-30"}, "kg_out": {kgOut},
		"box_count": {"48"}, "box_spec": {"thùng 10 kg"}, "ticket": ids}
}

func TestBatchKeepsMarketsApart(t *testing.T) {
	server, store, _ := lotsFixture(t)
	rec := do(server, "POST", "/intake/batches", officer, batchForm("CN", "450", ticketIDs(store, "A/CN", "C/VN")))
	mustStatus(t, rec, http.StatusConflict)
	mustContain(t, rec, "⛔", "Không trộn thị trường", "vườn C")
	if len(store.packing().batches["BT"]) != 0 {
		t.Fatal("a mixed batch was saved")
	}
	mustStatus(t, do(server, "POST", "/intake/batches", officer, batchForm("CN", "480", ticketIDs(store, "A/CN", "B/CN"))), http.StatusSeeOther)
	b := store.packing().batches["BT"][0]
	if b.KgIn != 500 || b.KgOut != 480 || b.ShrinkagePct != 4 || b.TicketCount != 2 || b.CreatedBySub != "o1" {
		t.Errorf("batch = %+v", b)
	}
	// The same tickets cannot go into a second batch.
	mustStatus(t, do(server, "POST", "/intake/batches", officer, batchForm("CN", "100", ticketIDs(store, "A/CN"))), http.StatusConflict)
}

func TestBatchMassBalanceAndShrinkageAlert(t *testing.T) {
	server, store, core := lotsFixture(t)
	ids := ticketIDs(store, "A/CN", "B/CN")
	mustStatus(t, do(server, "POST", "/intake/batches", officer, batchForm("CN", "501", ids)), http.StatusUnprocessableEntity)
	rec := do(server, "POST", "/intake/batches", officer, batchForm("CN", "450", ids)) // 10% > 8%
	mustStatus(t, rec, http.StatusUnprocessableEntity)
	mustContain(t, rec, "nhập lý do hao hụt")
	if len(core.notified) != 0 {
		t.Error("a refused batch told the managers")
	}
	form := batchForm("CN", "450", ids)
	form.Set("shrinkage_reason", "Quả nám sau mưa")
	mustStatus(t, do(server, "POST", "/intake/batches", officer, form), http.StatusSeeOther)
	if len(core.notified) != 1 || core.notified[0].n.Roles[0] != "manager" || !strings.Contains(core.notified[0].n.Body, "10.00%") ||
		core.notified[0].who.Htx != "BT" {
		t.Errorf("notified = %+v", core.notified)
	}
	if len(core.audits) != 1 || core.audits[0].op != auditOpBatch {
		t.Errorf("audits = %+v", core.audits)
	}
}

func TestShrinkageThresholdIsTheCooperatives(t *testing.T) {
	server, store, core := lotsFixture(t)
	mustStatus(t, do(server, "POST", "/manage/settings", officer, url.Values{"shrinkage_threshold_pct": {"12"}}), http.StatusForbidden)
	mustStatus(t, do(server, "POST", "/manage/settings", manager, url.Values{"shrinkage_threshold_pct": {"101"}}), http.StatusUnprocessableEntity)
	mustStatus(t, do(server, "POST", "/manage/settings", manager, url.Values{"shrinkage_threshold_pct": {"12"}}), http.StatusSeeOther)
	mustContain(t, do(server, "GET", "/manage/settings", officer, nil), `value="12.00"`)
	mustStatus(t, do(server, "POST", "/intake/batches", officer, batchForm("CN", "450", ticketIDs(store, "A/CN", "B/CN"))), http.StatusSeeOther)
	if len(core.notified) != 0 {
		t.Error("10% under a 12% threshold told the managers")
	}
}

func TestPackedTicketCannotBeVoided(t *testing.T) {
	server, store, _ := lotsFixture(t)
	ids := ticketIDs(store, "A/CN")
	mustStatus(t, do(server, "POST", "/intake/batches", officer, batchForm("CN", "290", ids)), http.StatusSeeOther)
	rec := do(server, "POST", "/intake/tickets/"+ids[0]+"/void", officer, url.Values{"reason": {"thử"}})
	mustStatus(t, rec, http.StatusConflict)
	mustContain(t, rec, "đã vào mẻ đóng gói")
	mustContain(t, do(server, "GET", "/intake/tickets?day=2026-11-30", officer, nil), "Đã vào mẻ đóng gói")
}

// The scene of spec section 5: A and B ship to CN; C's CN fruit cannot, and the refusal names orchard C.
func TestLotBehindThePUCAndPHCGate(t *testing.T) {
	server, store, core := lotsFixture(t)
	mustStatus(t, do(server, "POST", "/intake/batches", officer, batchForm("CN", "580", ticketIDs(store, "A/CN", "B/CN", "C/CN"))), http.StatusSeeOther)
	batch := store.packing().batches["BT"][0]
	rec := do(server, "POST", "/intake/lots", manager, url.Values{"batch_id": {batch.ID}})
	mustStatus(t, rec, http.StatusConflict)
	mustContain(t, rec, "⛔", "cả lô bị chặn", "vườn C", "BT-HTN-002 không có thị trường CN")
	if len(store.packing().lots["BT"]) != 0 || len(core.audits) != 1 { // the batch's event only
		t.Fatalf("a blocked lot left traces: lots %d, audits %+v", len(store.packing().lots["BT"]), core.audits)
	}
	mustStatus(t, do(server, "POST", "/intake/batches", officer, batchForm("CN", "480", nil)), http.StatusUnprocessableEntity)
}

func TestLotIsNumberedAndRecordedInTheAuditChain(t *testing.T) {
	server, store, core := lotsFixture(t)
	mustStatus(t, do(server, "POST", "/intake/batches", officer, batchForm("CN", "480", ticketIDs(store, "A/CN", "B/CN"))), http.StatusSeeOther)
	vn := batchForm("VN", "390", ticketIDs(store, "C/VN"))
	vn.Del("facility_code")
	mustStatus(t, do(server, "POST", "/intake/batches", officer, vn), http.StatusSeeOther)
	batches := store.packing().batches["BT"]
	mustStatus(t, do(server, "POST", "/intake/lots", manager, url.Values{"batch_id": {batches[0].ID}, "cold_room_code": {"KL-01"}}), http.StatusSeeOther)
	mustStatus(t, do(server, "POST", "/intake/lots", manager, url.Values{"batch_id": {batches[1].ID}}), http.StatusSeeOther)
	lots := store.packing().lots["BT"]
	if len(lots) != 2 || lots[0].LotCode != "DF-BT-20261130-1" || lots[1].LotCode != "DF-BT-20261130-2" {
		t.Fatalf("lots = %+v", lots)
	}
	if lots[0].PHCCode != "BT-PHC-01" || strings.Join(lots[0].PUCCodes, ",") != "BT-HTN-001" || lots[0].ColdRoomCode != "KL-01" || !tokenPattern.MatchString(lots[0].QRToken) {
		t.Errorf("lot = %+v", lots[0])
	}
	var lotEvents []fakeAudit
	for _, a := range core.audits {
		if a.op == auditOpLot {
			lotEvents = append(lotEvents, a)
		}
	}
	if len(lotEvents) != 2 || lotEvents[0].subject != "lot:DF-BT-20261130-1" || lotEvents[0].who.Htx != "BT" {
		t.Fatalf("lot events = %+v", lotEvents)
	}
	for key := range lotEvents[0].details {
		if strings.Contains(key, "price") || strings.Contains(key, "household") || strings.Contains(key, "sub") {
			t.Errorf("the public chain carries %q", key)
		}
	}
	// A batch has one lot.
	mustStatus(t, do(server, "POST", "/intake/lots", manager, url.Values{"batch_id": {batches[0].ID}}), http.StatusConflict)
}

func TestLotIsNotSavedWithoutItsAuditEvent(t *testing.T) {
	server, store, core := lotsFixture(t)
	mustStatus(t, do(server, "POST", "/intake/batches", officer, batchForm("CN", "480", ticketIDs(store, "A/CN", "B/CN"))), http.StatusSeeOther)
	core.failAudit = errNoCore
	mustStatus(t, do(server, "POST", "/intake/lots", manager, url.Values{"batch_id": {store.packing().batches["BT"][0].ID}}), http.StatusBadGateway)
	if len(store.packing().lots["BT"]) != 0 {
		t.Error("a lot was saved without its audit event")
	}
	core.failAudit = nil
	mustStatus(t, do(server, "POST", "/intake/lots", manager, url.Values{"batch_id": {store.packing().batches["BT"][0].ID}}), http.StatusSeeOther)
	if store.packing().lots["BT"][0].LotCode != "DF-BT-20261130-1" {
		t.Errorf("the number was used up by the failed try: %s", store.packing().lots["BT"][0].LotCode)
	}
}

func lotOfFixture(t *testing.T, server *Server, store *fakeStore) ExportLot {
	t.Helper()
	p := Pesticide{Name: "Anvil 5SC", ActiveIngredient: "Hexaconazole", Active: true}
	_ = store.SavePesticide(bg, "BT", p)
	p = store.intake().pesticides["BT"][0]
	_ = store.SetPHI(bg, "BT", p.ID, "CN", 14)
	_ = store.AddLog(bg, "BT", CultivationLog{OrchardID: store.orchards["BT"]["A"].ID, Activity: "SPRAY", PesticideID: p.ID,
		PerformedOn: day("2026-11-01"), RecordedBySub: "f1", RecordedByName: "Nguyễn Văn Phun"})
	mustStatus(t, do(server, "POST", "/intake/batches", officer, batchForm("CN", "480", ticketIDs(store, "A/CN", "B/CN"))), http.StatusSeeOther)
	mustStatus(t, do(server, "POST", "/intake/lots", manager, url.Values{"batch_id": {store.packing().batches["BT"][0].ID}}), http.StatusSeeOther)
	return store.packing().lots["BT"][0]
}

func TestPublicTraceShowsTheLotAndNoPersonOrPrice(t *testing.T) {
	server, store, core := lotsFixture(t)
	lot := lotOfFixture(t, server, store)
	core.auditResult = AuditResult{ChainIntact: true, Events: []AuditEvent{{Op: auditOpLot, EventHash: "abcdef0123456789abcdef"}}}
	rec := do(server, "GET", "/public/BT/lot/"+lot.QRToken, "", nil)
	mustStatus(t, rec, http.StatusOK)
	mustContain(t, rec, lot.LotCode, "BT-HTN-001", "BT-PHC-01", "Anvil 5SC", "01/11/2026", "Chuỗi kiểm toán còn nguyên", "abcdef01 23456789", "<svg",
		"https://demo.example.org/apps/dragon-fruit/public/BT/lot/"+lot.QRToken)
	mustNotContain(t, rec, "hh-A", "hh-B", "31.000", "31000", "Nguyễn Văn Phun", "Vườn A", "<script")
	// The view is cached for a minute: a second view costs no core call.
	do(server, "GET", "/public/BT/lot/"+lot.QRToken, "", nil)
	if len(core.eventsCalls) != 1 || core.eventsCalls[0].who.Htx != "BT" {
		t.Errorf("events calls = %+v", core.eventsCalls)
	}
}

func TestPublicTraceRefusesOddAddresses(t *testing.T) {
	server, store, _ := lotsFixture(t)
	lot := lotOfFixture(t, server, store)
	for _, path := range []string{
		"/public/TC/lot/" + lot.QRToken, // another cooperative
		"/public/BT/lot/" + strings.Repeat("0", 32),
		"/public/BT/lot/" + lot.LotCode, // the lot code is not the address
		"/public/bt/lot/" + lot.QRToken,
	} {
		mustStatus(t, do(server, "GET", path, "", nil), http.StatusNotFound)
	}
	mustStatus(t, do(server, "GET", "/public/BT/lot/"+lot.QRToken, "", nil, "X-Dxos-App-Gateway", ""), http.StatusForbidden)
}

func TestPublicTraceSaysWhenTheChainCannotBeRead(t *testing.T) {
	server, store, core := lotsFixture(t)
	lot := lotOfFixture(t, server, store)
	core.failEvents = errNoCore
	mustContain(t, do(server, "GET", "/public/BT/lot/"+lot.QRToken, "", nil), "Chưa kiểm tra được chuỗi kiểm toán")
	core.failEvents, core.auditResult = nil, AuditResult{ChainIntact: false, Events: []AuditEvent{{Op: auditOpLot, EventHash: "ff"}}}
	server.audit = newTTLCache[AuditResult](server.cfg.Now, auditCacheTTL, auditCacheMax)
	mustContain(t, do(server, "GET", "/public/BT/lot/"+lot.QRToken, "", nil), "Chuỗi kiểm toán có vấn đề")
}

func TestLabelHasTheLotAndItsQRCode(t *testing.T) {
	server, store, _ := lotsFixture(t)
	lot := lotOfFixture(t, server, store)
	rec := do(server, "GET", "/intake/lots/"+lot.LotCode+"/label", officer, nil)
	mustStatus(t, rec, http.StatusOK)
	mustContain(t, rec, lot.LotCode, "BT-HTN-001", "BT-PHC-01", "480.0 kg", "48 thùng", "<svg", "print-sheet")
	mustStatus(t, do(server, "GET", "/intake/lots/DF-BT-20261130-9/label", officer, nil), http.StatusNotFound)
	mustStatus(t, do(server, "GET", "/intake/lots/"+lot.LotCode+"/label", farmer, nil), http.StatusForbidden)
	mustContain(t, do(server, "GET", "/intake/lots", manager, nil), lot.LotCode, "Trang công khai")
}

func TestAuditCacheDropsTheOldest(t *testing.T) {
	now := testNow
	cache := newTTLCache[AuditResult](func() time.Time { return now }, auditCacheTTL, 2)
	cache.put("a", AuditResult{ChainIntact: true})
	cache.put("b", AuditResult{})
	cache.put("c", AuditResult{})
	if _, ok := cache.get("a"); ok {
		t.Error("the oldest entry stayed past the bound")
	}
	if _, ok := cache.get("c"); !ok {
		t.Error("the newest entry is missing")
	}
	now = now.Add(auditCacheTTL)
	if _, ok := cache.get("c"); ok {
		t.Error("an entry outlived its time")
	}
}
