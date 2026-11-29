// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"testing"
	"time"
)

const lotPath = "/public/ST/lot/ST-20261130-1"

func traceFixture(t *testing.T) (*Server, *fakeStore, *fakeCore) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Name: "Ao noi bo cua HTX", Active: true}}
	store.harvests["ST"] = []Harvest{{LotCode: "ST-20261130-1", PondCode: "A1", HarvestedOn: day(2026, 11, 30), WeightKg: 480.5, SizePerKg: 55}}
	store.feedings["ST"] = []Feeding{
		{ID: "1", PondCode: "A1", FedOn: day(2026, 11, 1), Feed: "Cám 3 mm", AmountKg: 10, RecordedByName: "Nguyen Van A", RecordedBySub: "sub-of-a"},
		{ID: "2", PondCode: "A1", FedOn: day(2026, 10, 25), Feed: "Cám cũ", AmountKg: 9}, // 36 days before the harvest
		{ID: "3", PondCode: "A1", FedOn: day(2026, 12, 2), Feed: "Sau thu hoạch", AmountKg: 9},
		{ID: "4", PondCode: "A2", FedOn: day(2026, 11, 2), Feed: "Ao khác", AmountKg: 9},
	}
	core.auditResult = AuditResult{ChainIntact: true, Events: []AuditEvent{
		{Op: "HARVEST_RECORDED", Subject: "lot:ST-20261130-1", EventHash: "d34db33f" + "00112233445566778899aabbccddeeff00112233445566778899aabb", RecordedAt: testNow},
	}}
	return server, store, core
}

func TestTracePageShowsTheLotAndTheIntactChain(t *testing.T) {
	server, _, _ := traceFixture(t)
	rec := do(server, "GET", lotPath, "", nil) // a visitor: no token
	mustStatus(t, rec, 200)
	contains(t, rec, "ST-20261130-1", "A1", "30/11/2026", "480.5", "Cám 3 mm", "d34db33f", "Chuỗi kiểm toán còn nguyên")
	lacks(t, rec, "Cám cũ", "Sau thu hoạch", "Ao khác", "Chuỗi kiểm toán có vấn đề")
}

func TestTracePageShowsNoPersonNorInternalName(t *testing.T) {
	server, _, _ := traceFixture(t)
	rec := do(server, "GET", lotPath, "", nil)
	lacks(t, rec, "Nguyen Van A", "sub-of-a", "Ao noi bo cua HTX", "user:")
}

func TestTracePageReportsABrokenChain(t *testing.T) {
	server, _, core := traceFixture(t)
	core.auditResult.ChainIntact = false
	rec := do(server, "GET", lotPath, "", nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Chuỗi kiểm toán có vấn đề")
	lacks(t, rec, "Chuỗi kiểm toán còn nguyên")
}

func TestTracePageNeverClaimsAnIntactChainWithoutTheEvent(t *testing.T) {
	server, _, core := traceFixture(t)
	core.auditResult = AuditResult{ChainIntact: true} // an empty list answers true and proves nothing
	rec := do(server, "GET", lotPath, "", nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Chưa có sự kiện kiểm toán")
	lacks(t, rec, "Chuỗi kiểm toán còn nguyên")
	core.failEvents = errNoCore
	rec = do(server, "GET", lotPath, "", nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Chưa kiểm tra được chuỗi kiểm toán", "480.5")
	lacks(t, rec, "Chuỗi kiểm toán còn nguyên")
}

func TestTracePageReadsTheAuditChainInAppModeForThePathCooperative(t *testing.T) {
	server, _, core := traceFixture(t)
	do(server, "GET", lotPath, "", nil)
	if len(core.eventsCalls) != 1 {
		t.Fatalf("audit reads = %+v", core.eventsCalls)
	}
	read := core.eventsCalls[0]
	if read.who.Htx != "ST" || read.who.Authorization != "" || read.subject != "lot:ST-20261130-1" {
		t.Errorf("audit read = %+v", read)
	}
	if len(core.audits) != 0 {
		t.Error("a public page wrote to the chain")
	}
}

func TestTracePageEscapesEveryValue(t *testing.T) {
	server, store, _ := traceFixture(t)
	store.feedings["ST"][0].Feed = "<img src=x onerror=alert(1)>"
	rec := do(server, "GET", lotPath, "", nil)
	lacks(t, rec, "<img src=x")
	contains(t, rec, "&lt;img src=x")
}

func TestTracePageRefusesWhatIsNotALotOfThatCooperative(t *testing.T) {
	server, store, core := traceFixture(t)
	store.harvests["TC"] = []Harvest{{LotCode: "TC-20261130-1", PondCode: "Z", HarvestedOn: day(2026, 11, 30), WeightKg: 1, SizePerKg: 1}}
	for _, path := range []string{
		"/public/ST/lot/TC-20261130-1", // a lot of another cooperative under this cooperative's path
		"/public/TC/lot/ST-20261130-1",
		"/public/ST/lot/ST-20261130-9",
		"/public/ST/lot/..%2F..%2Fetc",
		"/public/ST/lot/ST-20261130-1%0A",
		"/public/ST/lot/%3Cscript%3E",
		"/public/st/lot/ST-20261130-1",
		"/public/ST/lot/ST-2026-1",
	} {
		mustStatus(t, do(server, "GET", path, "", nil), 404)
	}
	if len(core.readingCall) != 0 {
		t.Error("the core was called")
	}
}

func TestTracePageShowsTheQRCodeOfItsOwnAddress(t *testing.T) {
	server, _, _ := traceFixture(t)
	rec := do(server, "GET", lotPath+"?theme=dark", "", nil)
	contains(t, rec, "<svg", "https://demo.example.org/apps/shrimp-farm/public/ST/lot/ST-20261130-1")
}

func TestTracePageWithoutAPublicAddressHasNoQRCode(t *testing.T) {
	server, store, core := traceFixture(t)
	server2 := NewServer(store, core, Config{Secret: testSecret, Now: func() time.Time { return testNow }})
	rec := do(server2, "GET", lotPath, "", nil)
	mustStatus(t, rec, 200)
	lacks(t, rec, "<svg")
	contains(t, rec, "480.5")
	_ = server
}
