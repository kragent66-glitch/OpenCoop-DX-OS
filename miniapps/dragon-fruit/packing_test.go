// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"strings"
	"testing"
)

func TestSegregationKeepsOneMarketPerBatch(t *testing.T) {
	tickets := []Ticket{{ID: "1", OrchardCode: "A", Market: "EU"}, {ID: "2", OrchardCode: "C", Market: "VN"}}
	gate := CheckSegregation("EU", tickets, nil)
	if gate == nil || gate.Status != 409 || !strings.Contains(gate.Message, "vườn C") || !strings.Contains(gate.Message, "VN") {
		t.Fatalf("a VN ticket in an EU batch: %+v", gate)
	}
	if gate := CheckSegregation("EU", tickets[:1], nil); gate != nil {
		t.Errorf("one market: %+v", gate)
	}
	if gate := CheckSegregation("EU", tickets[:1], map[string]bool{"1": true}); gate == nil || gate.Reason != "packed" {
		t.Errorf("a packed ticket: %+v", gate)
	}
	if gate := CheckSegregation("EU", []Ticket{{ID: "1", Market: "EU", Voided: true}}, nil); gate == nil || gate.Reason != "voided" {
		t.Errorf("a voided ticket: %+v", gate)
	}
	if gate := CheckSegregation("EU", nil, nil); gate == nil || gate.Status != 422 {
		t.Errorf("no ticket: %+v", gate)
	}
}

func TestMassBalance(t *testing.T) {
	if _, _, gate := MassBalance(1000, 1000.1, 8, ""); gate == nil || gate.Status != 422 || gate.Reason != "mass_balance" {
		t.Errorf("more out than in: %+v", gate)
	}
	pct, alert, gate := MassBalance(1000, 950, 8, "")
	if gate != nil || alert || pct != 5 {
		t.Errorf("5%%: %v %v %+v", pct, alert, gate)
	}
	pct, alert, gate = MassBalance(1000, 920, 8, "")
	if gate != nil || alert || pct != 8 {
		t.Errorf("exactly at the threshold: %v %v %+v", pct, alert, gate)
	}
	if _, _, gate := MassBalance(1000, 900, 8, "  "); gate == nil || gate.Reason != "shrinkage_reason" || !strings.Contains(gate.Message, "10.00%") {
		t.Errorf("10%% without a reason: %+v", gate)
	}
	pct, alert, gate = MassBalance(1000, 900, 8, "Quả nám do mưa")
	if gate != nil || !alert || pct != 10 {
		t.Errorf("10%% with a reason: %v %v %+v", pct, alert, gate)
	}
	if _, _, gate := MassBalance(1000, 0, 8, ""); gate == nil {
		t.Error("nothing out was accepted")
	}
}

func area(code string, from, to string, markets ...string) *GrowingArea {
	return &GrowingArea{Code: code, AllowedMarkets: markets, ValidFrom: day(from), ValidTo: day(to)}
}

var (
	marketCN = Market{Code: "CN", RequiresPUC: true, RequiresPHC: true}
	marketVN = Market{Code: "VN"}
	puc001   = area("BT-HTN-001", "2026-01-01", "2027-12-31", "CN", "EU")
	puc002   = area("BT-HTN-002", "2026-01-01", "2027-12-31", "VN")
	phc      = &Facility{Code: "BT-PHC-01", AllowedMarkets: []string{"CN", "EU"}, ValidTo: day("2027-06-30")}
)

// The scene of spec section 5: orchards A and B have BT-HTN-001 (CN, EU), orchard C has BT-HTN-002 (VN only).
func TestExportCodeGateBlocksTheWholeLotAndNamesTheOrchard(t *testing.T) {
	exportOn := day("2026-11-30")
	ok := LotFacts{Market: marketCN, Orchards: []LotOrchard{{Code: "A", PUC: puc001}, {Code: "B", PUC: puc001}}, Facility: phc}
	if gate := CheckExportCodes(ok, exportOn); gate != nil {
		t.Fatalf("A and B to CN: %+v", gate)
	}
	withC := ok
	withC.Orchards = append(append([]LotOrchard(nil), ok.Orchards...), LotOrchard{Code: "C", PUC: puc002})
	gate := CheckExportCodes(withC, exportOn)
	if gate == nil || gate.Status != 409 || !strings.Contains(gate.Message, "vườn C") || strings.Contains(gate.Message, "vườn A") ||
		!strings.Contains(gate.Message, "không có thị trường CN") {
		t.Fatalf("C to CN: %+v", gate)
	}
	withD := withC
	withD.Orchards = append(withD.Orchards, LotOrchard{Code: "D"})
	if gate := CheckExportCodes(withD, exportOn); gate == nil || !strings.Contains(gate.Message, "vườn C") || !strings.Contains(gate.Message, "vườn D chưa có mã vùng trồng") {
		t.Errorf("every failing orchard is named: %+v", gate)
	}
	// The domestic market asks for no code: the same orchards go.
	vn := withD
	vn.Market, vn.Facility = marketVN, nil
	if gate := CheckExportCodes(vn, exportOn); gate != nil {
		t.Errorf("VN: %+v", gate)
	}
}

func TestExportCodeGateChecksValidityDates(t *testing.T) {
	facts := LotFacts{Market: marketCN, Orchards: []LotOrchard{{Code: "A", PUC: area("P", "2026-01-01", "2026-11-29", "CN")}}, Facility: phc}
	if gate := CheckExportCodes(facts, day("2026-11-30")); gate == nil || !strings.Contains(gate.Message, "hết hiệu lực") {
		t.Errorf("expired the day before: %+v", gate)
	}
	if gate := CheckExportCodes(facts, day("2026-11-29")); gate != nil {
		t.Errorf("the last valid day: %+v", gate)
	}
	facts.Orchards[0].PUC = area("P", "2026-12-01", "2027-12-31", "CN")
	if gate := CheckExportCodes(facts, day("2026-11-30")); gate == nil {
		t.Error("a code not valid yet was accepted")
	}
}

func TestExportCodeGateChecksThePackingFacility(t *testing.T) {
	base := LotFacts{Market: marketCN, Orchards: []LotOrchard{{Code: "A", PUC: puc001}}}
	if gate := CheckExportCodes(base, day("2026-11-30")); gate == nil || !strings.Contains(gate.Message, "chưa có cơ sở đóng gói") {
		t.Errorf("no facility: %+v", gate)
	}
	base.Facility = &Facility{Code: "F", AllowedMarkets: []string{"EU"}, ValidTo: day("2027-01-01")}
	if gate := CheckExportCodes(base, day("2026-11-30")); gate == nil || !strings.Contains(gate.Message, "cơ sở đóng gói F không có thị trường CN") {
		t.Errorf("facility without CN: %+v", gate)
	}
	base.Facility = &Facility{Code: "F", AllowedMarkets: []string{"CN"}, ValidTo: day("2026-11-29")}
	if gate := CheckExportCodes(base, day("2026-11-30")); gate == nil || !strings.Contains(gate.Message, "hết hạn") {
		t.Errorf("expired facility: %+v", gate)
	}
}

func TestLotCodeAndToken(t *testing.T) {
	if got := LotCode("BT", day("2026-11-30"), 2); got != "DF-BT-20261130-2" || !lotCodePattern.MatchString(got) {
		t.Errorf("lot code = %q", got)
	}
	a, errA := newQRToken()
	b, errB := newQRToken()
	if errA != nil || errB != nil || a == b || !tokenPattern.MatchString(a) {
		t.Errorf("tokens %q %q", a, b)
	}
}
