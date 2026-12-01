// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"
)

func spray(on, product string, phi int) Spray {
	return Spray{ID: on + product, BlockCode: "B1", SprayedOn: on, ProductName: product, PhiDays: phi, PhiUntil: addDays(on, phi)}
}

func TestPhiClearOn(t *testing.T) {
	void := spray("2026-11-28", "Voided", 30)
	void.Voided = true
	cases := []struct {
		name        string
		sprays      []Spray
		day         string
		ok          bool
		until, prod string
	}{
		{"no spray", nil, "2026-12-01", true, "", ""},
		{"voided spray is ignored", []Spray{void}, "2026-12-01", true, "", ""},
		{"inside the period", []Spray{spray("2026-11-28", "A", 7)}, "2026-12-01", false, "2026-12-05", "A"},
		{"the exact phi_until day passes", []Spray{spray("2026-11-28", "A", 4)}, "2026-12-02", true, "2026-12-02", "A"},
		{"the day before phi_until is blocked", []Spray{spray("2026-11-28", "A", 4)}, "2026-12-01", false, "2026-12-02", "A"},
		{"several sprays, the latest until wins", []Spray{spray("2026-11-20", "Long", 30), spray("2026-11-29", "Short", 3), spray("2026-11-25", "Mid", 10)}, "2026-12-05", false, "2026-12-20", "Long"},
		{"a spray dated after the lot day still blocks", []Spray{spray("2026-12-01", "Late", 0)}, "2026-11-29", false, "2026-12-01", "Late"},
		{"a voided spray does not hide a live one", []Spray{void, spray("2026-11-28", "A", 2)}, "2026-11-30", true, "2026-11-30", "A"},
	}
	for _, c := range cases {
		ok, until, product := phiClearOn(c.sprays, c.day)
		if ok != c.ok || until != c.until || product != c.prod {
			t.Errorf("%s: got (%v, %q, %q), want (%v, %q, %q)", c.name, ok, until, product, c.ok, c.until, c.prod)
		}
	}
}

func TestWindows(t *testing.T) {
	today := "2026-12-01"
	for _, c := range []struct {
		day  string
		back int
		want bool
	}{
		{"2026-12-01", harvestBackDays, true}, {"2026-11-28", harvestBackDays, true}, {"2026-11-27", harvestBackDays, false}, {"2026-12-02", harvestBackDays, false},
		{"2026-12-01", sprayBackDays, true}, {"2026-11-24", sprayBackDays, true}, {"2026-11-23", sprayBackDays, false}, {"2026-12-02", sprayBackDays, false},
		{"", sprayBackDays, false}, {"not a date", sprayBackDays, false}, {"2026-13-40", sprayBackDays, false}, {"2026-12-1", sprayBackDays, false},
	} {
		if got := inWindow(c.day, today, c.back); got != c.want {
			t.Errorf("inWindow(%q, back %d) = %v, want %v", c.day, c.back, got, c.want)
		}
	}
	if addDays("2026-12-30", 3) != "2027-01-02" || addDays("2026-03-01", -1) != "2026-02-28" || addDays("junk", 1) != "" {
		t.Error("addDays crosses a month or a year wrongly")
	}
}

// Review Focus 3: 17:30 UTC on 1 December is already 2 December in Vietnam.
func TestVietnamDayIsNotTheUTCDay(t *testing.T) {
	instant := time.Date(2026, 12, 1, 17, 30, 0, 0, time.UTC)
	today := vnDay(instant)
	if today != "2026-12-02" {
		t.Fatalf("vnDay = %q, want 2026-12-02", today)
	}
	if !inWindow("2026-12-02", today, harvestBackDays) {
		t.Error("the Vietnam day is outside its own window")
	}
	if inWindow("2026-11-28", today, harvestBackDays) || !inWindow("2026-11-29", today, harvestBackDays) {
		t.Error("the harvest window did not move with the Vietnam day")
	}
	if vnDay(time.Date(2026, 12, 1, 16, 59, 0, 0, time.UTC)) != "2026-12-01" {
		t.Error("16:59 UTC is still 1 December in Vietnam")
	}
}

func TestBreachedLots(t *testing.T) {
	lots := []HarvestLot{
		{Code: "B1-261125-1", HarvestedOn: "2026-11-25"},
		{Code: "B1-261130-1", HarvestedOn: "2026-11-30"},
		{Code: "B1-261205-1", HarvestedOn: "2026-12-05"},
	}
	// A spray on 29 Nov with 3 days clears on 2 Dec: the lots of 25 and 30 Nov are inside it, the one of 5 Dec is not.
	// The lot of 25 Nov was harvested before the spray; the gate does not tell before from after (spec 4.4).
	got := breachedLots([]Spray{spray("2026-11-29", "A", 3)}, lots)
	if want := []string{"B1-261125-1", "B1-261130-1"}; !reflect.DeepEqual(got, want) {
		t.Errorf("breached = %v, want %v", got, want)
	}
	voided := spray("2026-11-29", "A", 3)
	voided.Voided = true
	if got := breachedLots([]Spray{voided}, lots); len(got) != 0 {
		t.Errorf("a voided spray flagged %v", got)
	}
	if got := breachedLots([]Spray{spray("2026-11-20", "A", 5)}, lots); len(got) != 0 {
		t.Errorf("a spray cleared on 25 Nov flagged %v (the exact day passes)", got)
	}
	if got := breachedLots(nil, lots); len(got) != 0 {
		t.Errorf("no spray flagged %v", got)
	}
}

func TestNeedsIrradiation(t *testing.T) {
	for market, want := range map[string]bool{"US": true, "AU": true, "JP": false, "CN": false, "EU": false, "KR": false, "OTHER": false, "": false} {
		if needsIrradiation(market) != want {
			t.Errorf("needsIrradiation(%q) != %v", market, want)
		}
	}
}

func TestCloseProblem(t *testing.T) {
	full := &Irradiation{Facility: "Trung tâm chiếu xạ", On: "2026-11-30", DoseKgy: 0.4, CertNo: "CX-1"}
	lot := HarvestLot{Code: "B1-261130-1", QuantityKg: 100}
	open := func(market string, irr *Irradiation) ExportBatch {
		return ExportBatch{Code: "LN-XK-20261201-1", Market: market, Status: "OPEN", Irradiation: irr}
	}
	if closeProblem(open("JP", nil), nil) == "" {
		t.Error("an empty batch can be closed")
	}
	breached := lot
	breached.PhiBreach = true
	if p := closeProblem(open("JP", nil), []HarvestLot{lot, breached}); !strings.Contains(p, breached.Code) {
		t.Errorf("a breached lot is not named: %q", p)
	}
	if p := closeProblem(open("JP", nil), []HarvestLot{lot}); p != "" {
		t.Errorf("JP without irradiation is fine, got %q", p)
	}
	for _, market := range []string{"US", "AU"} {
		if closeProblem(open(market, nil), []HarvestLot{lot}) == "" {
			t.Errorf("%s without irradiation closed", market)
		}
		for name, mutate := range map[string]func(*Irradiation){
			"facility": func(i *Irradiation) { i.Facility = "" }, "date": func(i *Irradiation) { i.On = "" },
			"dose": func(i *Irradiation) { i.DoseKgy = 0 }, "cert": func(i *Irradiation) { i.CertNo = "" },
		} {
			partial := *full
			mutate(&partial)
			if closeProblem(open(market, &partial), []HarvestLot{lot}) == "" {
				t.Errorf("%s with the %s missing closed", market, name)
			}
		}
		if p := closeProblem(open(market, full), []HarvestLot{lot}); p != "" {
			t.Errorf("%s with the full record: %q", market, p)
		}
	}
	closed := open("JP", nil)
	closed.Status = "CLOSED"
	if closeProblem(closed, []HarvestLot{lot}) == "" {
		t.Error("a closed batch closes again")
	}
}

func TestCodes(t *testing.T) {
	if got := lotCode("B1", "2026-12-01", 3); got != "B1-261201-3" {
		t.Errorf("lotCode = %q", got)
	}
	if got := batchCode("LN", "2026-12-01", 12); got != "LN-XK-20261201-12" {
		t.Errorf("batchCode = %q", got)
	}
}

func TestExportEventGroupsByHousehold(t *testing.T) {
	lots := []HarvestLot{
		{Code: "A-1", BlockCode: "A", QuantityKg: 100}, {Code: "A-2", BlockCode: "A", QuantityKg: 50},
		{Code: "B-1", BlockCode: "B", QuantityKg: 70}, {Code: "C-1", BlockCode: "C", QuantityKg: 30}, {Code: "D-1", BlockCode: "D", QuantityKg: 5},
	}
	topic, subject, payload := exportEvent(ExportBatch{Code: "LN-XK-20261201-1", Market: "JP"}, lots, map[string]string{"A": "hh1", "B": "hh2", "C": ""})
	if topic != "export_batch.closed" || subject != "export_batch:LN-XK-20261201-1" {
		t.Fatalf("topic/subject = %q, %q", topic, subject)
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"batch_code":"LN-XK-20261201-1","lines":[{"household_id":"hh1","quantity_kg":150},{"household_id":"hh2","quantity_kg":70},{"household_id":null,"quantity_kg":35}],"market":"JP","total_kg":255}`
	if string(raw) != want {
		t.Errorf("payload =\n%s\nwant\n%s", raw, want)
	}
}

func TestExportEventStaysUnderTheEventLimit(t *testing.T) {
	var lots []HarvestLot
	households := map[string]string{}
	for i := 0; i < maxLotsPerBatch; i++ {
		block := string(rune('A'+i/26)) + string(rune('a'+i%26))
		lots = append(lots, HarvestLot{Code: block + "-1", BlockCode: block, QuantityKg: 100000})
		households[block] = "6f2c9a10-1b3d-4e5f-8a01-" + strings.Repeat("0", 11) + string(rune('a'+i%26)) // 36 characters, like a core id
	}
	_, _, payload := exportEvent(ExportBatch{Code: "LN-XK-20261201-1", Market: "JP"}, lots, households)
	raw, _ := json.Marshal(payload)
	if len(raw) >= 4096 {
		t.Errorf("payload is %d bytes with %d lots", len(raw), maxLotsPerBatch)
	}
}

func TestValidateBlock(t *testing.T) {
	good := Block{Code: "B1", Name: "Vườn trên đồi", AreaM2: 5000, TreeCount: 40}
	if err := validateBlock(&good); err != nil || good.Variety != "Vải thiều Thanh Hà" {
		t.Errorf("good block: err %v, variety %q", err, good.Variety)
	}
	for name, mutate := range map[string]func(*Block){
		"code with a space": func(b *Block) { b.Code = "B 1" }, "empty name": func(b *Block) { b.Name = "" },
		"negative area": func(b *Block) { b.AreaM2 = -1 }, "long puc": func(b *Block) { b.PUC = strings.Repeat("x", 41) },
	} {
		b := good
		mutate(&b)
		if validateBlock(&b) == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

func TestBlockSizesStayUnderInt4(t *testing.T) {
	for name, b := range map[string]Block{"area": {Code: "B1", Name: "x", AreaM2: 2147483648}, "trees": {Code: "B1", Name: "x", TreeCount: 2147483648}} {
		if validateBlock(&b) == nil {
			t.Errorf("%s over int4 accepted", name)
		}
	}
	if b := (Block{Code: "B1", Name: "x", AreaM2: 2147483647, TreeCount: 2147483647}); validateBlock(&b) != nil {
		t.Error("the int4 maximum was refused")
	}
}
