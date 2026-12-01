// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"net/url"
	"testing"
)

// intakeFixture is orchard A with a fungicide whose interval is VN 7, CN 14 and EU 21 days, the usual markets and
// grades, and today's prices.
func intakeFixture(t *testing.T) (*Server, *fakeStore, Orchard, Pesticide) {
	t.Helper()
	server, store, _ := newTestServer(t)
	seedMarkets(store, "BT")
	orchard := newOrchard(t, store, "A", 1200)
	for _, g := range defaultGrades {
		_ = store.SaveGrade(bg, "BT", g)
	}
	for _, m := range []string{"VN", "CN", "EU"} {
		_ = store.SavePrice(bg, "BT", Price{Date: day("2026-11-30"), Market: m, Grade: "G1", PriceVND: 25000})
	}
	_ = store.SavePesticide(bg, "BT", Pesticide{Name: "Anvil 5SC", Active: true})
	p := store.intake().pesticides["BT"][0]
	for market, d := range map[string]int{"VN": 7, "CN": 14, "EU": 21} {
		_ = store.SetPHI(bg, "BT", p.ID, market, d)
	}
	return server, store, orchard, p
}

func sprayForm(orchard, pesticideID, on string) url.Values {
	return url.Values{"orchard_code": {orchard}, "activity": {"SPRAY"}, "pesticide_id": {pesticideID}, "performed_on": {on}, "dose_text": {"20 ml/bình"}}
}

func ticketForm(market string) url.Values {
	return url.Values{"orchard_code": {"A"}, "market_code": {market}, "grade_code": {"G1"}, "harvested_on": {"2026-11-30"}, "weight_kg": {"500"}}
}

// The scene of spec section 5: sprayed 10 days ago, VN is taken, EU is refused with 11 days left.
func TestIntakeGateTakesVNAndRefusesEU(t *testing.T) {
	server, store, _, p := intakeFixture(t)
	mustStatus(t, do(server, "POST", "/field/logs", farmer, sprayForm("A", p.ID, "2026-11-20")), http.StatusSeeOther)
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticketForm("VN")), http.StatusSeeOther)
	rec := do(server, "POST", "/intake/tickets", officer, ticketForm("EU"))
	mustStatus(t, rec, http.StatusConflict)
	mustContain(t, rec, "⛔", `class="error gate"`, "Anvil 5SC", "EU", "còn 11 ngày", "11/12/2026")
	tickets := store.intake().tickets["BT"]
	if len(tickets) != 1 || tickets[0].Market != "VN" || tickets[0].UnitPriceVND != 25000 || tickets[0].AmountVND != 12500000 {
		t.Fatalf("tickets = %+v", tickets)
	}
	if len(store.intake().lockedFor) != 3 {
		t.Errorf("the log and both tickets lock the orchard: %v", store.intake().lockedFor)
	}
}

func TestIntakeGateRefusesAMissingInterval(t *testing.T) {
	server, store, _, _ := intakeFixture(t)
	_ = store.SavePesticide(bg, "BT", Pesticide{Name: "Thuốc mới", Active: true})
	var fresh Pesticide
	for _, p := range store.intake().pesticides["BT"] {
		if p.Name == "Thuốc mới" {
			fresh = p
		}
	}
	mustStatus(t, do(server, "POST", "/field/logs", officer, sprayForm("A", fresh.ID, "2026-10-01")), http.StatusSeeOther)
	rec := do(server, "POST", "/intake/tickets", officer, ticketForm("VN"))
	mustStatus(t, rec, http.StatusConflict)
	mustContain(t, rec, "Thuốc mới", "chưa khai thời gian cách ly")
}

func TestIntakeGateRefusesABannedPesticide(t *testing.T) {
	server, store, _, p := intakeFixture(t)
	p.BannedMarkets = []string{"CN"}
	_ = store.SavePesticide(bg, "BT", p)
	mustStatus(t, do(server, "POST", "/field/logs", officer, sprayForm("A", p.ID, "2026-10-15")), http.StatusSeeOther)
	mustContain(t, do(server, "POST", "/intake/tickets", officer, ticketForm("CN")), "bị cấm ở thị trường CN")
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticketForm("EU")), http.StatusSeeOther)
}

func TestIntakeWithoutSpraysPassesAndNeedsAPrice(t *testing.T) {
	server, store, _, _ := intakeFixture(t)
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticketForm("EU")), http.StatusSeeOther)
	form := ticketForm("EU")
	form.Set("grade_code", "G2") // no G2 price today
	rec := do(server, "POST", "/intake/tickets", officer, form)
	mustStatus(t, rec, http.StatusConflict)
	mustContain(t, rec, "Chưa công bố giá")
	if n := len(store.intake().tickets["BT"]); n != 1 {
		t.Errorf("tickets = %d", n)
	}
}

// A wrong spray line is replaced by a correction: the gate reads the correction, not the line it replaces.
func TestCorrectionReplacesTheSprayForTheGate(t *testing.T) {
	server, store, orchard, p := intakeFixture(t)
	mustStatus(t, do(server, "POST", "/field/logs", farmer, sprayForm("A", p.ID, "2026-11-28")), http.StatusSeeOther)
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticketForm("VN")), http.StatusConflict) // 2 days < 7
	wrong := store.intake().logs["BT"][0]
	mustContain(t, do(server, "GET", "/field/logs/"+wrong.ID+"/correct", farmer, nil), "Đính chính dòng ngày 28/11/2026")
	correction := sprayForm("", p.ID, "2026-11-10")
	correction.Del("orchard_code")
	correction.Set("corrects", wrong.ID)
	mustStatus(t, do(server, "POST", "/field/logs", farmer, correction), http.StatusSeeOther)
	logs := store.intake().logs["BT"]
	if len(logs) != 2 || logs[1].CorrectsID != wrong.ID || logs[1].OrchardID != orchard.ID || !logs[0].PerformedOn.Equal(day("2026-11-28")) {
		t.Fatalf("logs = %+v", logs)
	}
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticketForm("VN")), http.StatusSeeOther) // 20 days >= 7
	// A line is corrected once.
	mustStatus(t, do(server, "POST", "/field/logs", farmer, correction), http.StatusConflict)
	rec := do(server, "GET", "/field/logs", farmer, nil)
	mustContain(t, rec, "Đã được đính chính", "Đính chính")
}

func TestLogFormIsChecked(t *testing.T) {
	server, store, _, p := intakeFixture(t)
	for name, form := range map[string]url.Values{
		"spray without product": {"orchard_code": {"A"}, "activity": {"SPRAY"}, "performed_on": {"2026-11-29"}},
		"unknown activity":      {"orchard_code": {"A"}, "activity": {"DANCE"}, "performed_on": {"2026-11-29"}},
		"future day":            sprayForm("A", p.ID, "2026-12-01"),
		"too long ago":          sprayForm("A", p.ID, "2026-09-01"),
		"unknown orchard":       sprayForm("Z", p.ID, "2026-11-29"),
		"foreign cycle":         func() url.Values { f := sprayForm("A", p.ID, "2026-11-29"); f.Set("cycle_code", "NOPE"); return f }(),
	} {
		if rec := do(server, "POST", "/field/logs", farmer, form); rec.Code != http.StatusUnprocessableEntity {
			t.Errorf("%s: status %d", name, rec.Code)
		}
	}
	mustStatus(t, do(server, "POST", "/field/logs", farmer, url.Values{"orchard_code": {"A"}, "activity": {"WATER"}, "performed_on": {"2026-11-29"}}), http.StatusSeeOther)
	if l := store.intake().logs["BT"][0]; l.PesticideID != "" || l.RecordedBySub != "f1" || l.RecordedByName != "Nông dân" {
		t.Errorf("log = %+v", l)
	}
}

func TestTicketKeepsItsPriceWhenTheListChanges(t *testing.T) {
	server, store, _, _ := intakeFixture(t)
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticketForm("VN")), http.StatusSeeOther)
	mustStatus(t, do(server, "POST", "/manage/prices", manager, url.Values{"price_date": {"2026-11-30"}, "market_code": {"VN"}, "grade_code": {"G1"}, "price_vnd": {"30000"}}), http.StatusSeeOther)
	if tk := store.intake().tickets["BT"][0]; tk.UnitPriceVND != 25000 {
		t.Errorf("the ticket's price changed: %+v", tk)
	}
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticketForm("VN")), http.StatusSeeOther)
	if tk := store.intake().tickets["BT"][1]; tk.UnitPriceVND != 30000 {
		t.Errorf("a new ticket took %d", tk.UnitPriceVND)
	}
}

func TestTicketFormIsChecked(t *testing.T) {
	server, store, _, _ := intakeFixture(t)
	for name, change := range map[string][2]string{
		"future harvest":   {"harvested_on", "2026-12-01"},
		"old harvest":      {"harvested_on", "2026-11-01"},
		"no weight":        {"weight_kg", "0"},
		"unknown market":   {"market_code", "XX"},
		"unknown grade":    {"grade_code", "G9"},
		"unknown orchard":  {"orchard_code", "Z"},
		"cycle of nothing": {"cycle_code", "D9"},
	} {
		form := ticketForm("VN")
		form.Set(change[0], change[1])
		if rec := do(server, "POST", "/intake/tickets", officer, form); rec.Code != http.StatusUnprocessableEntity {
			t.Errorf("%s: status %d", name, rec.Code)
		}
	}
	_ = store.DeactivateOrchard(bg, "BT", "A")
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticketForm("VN")), http.StatusUnprocessableEntity)
	mustStatus(t, do(server, "POST", "/intake/tickets", farmer, ticketForm("VN")), http.StatusForbidden)
}

func TestVoidTicketNeedsAReasonAndCountsForNothing(t *testing.T) {
	server, store, _, _ := intakeFixture(t)
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticketForm("VN")), http.StatusSeeOther)
	id := store.intake().tickets["BT"][0].ID
	mustStatus(t, do(server, "POST", "/intake/tickets/"+id+"/void", officer, url.Values{"reason": {""}}), http.StatusUnprocessableEntity)
	mustStatus(t, do(server, "POST", "/intake/tickets/"+id+"/void", officer, url.Values{"reason": {"Cân nhầm vườn"}}), http.StatusSeeOther)
	mustStatus(t, do(server, "POST", "/intake/tickets/"+id+"/void", officer, url.Values{"reason": {"lần nữa"}}), http.StatusConflict)
	rec := do(server, "GET", "/intake/tickets?day=2026-11-30", officer, nil)
	mustContain(t, rec, "Đã hủy: Cân nhầm vườn", "Cộng phiếu còn hiệu lực: 0.0 kg")
	mustStatus(t, do(server, "POST", "/intake/tickets/00000000-0000-0000-0000-999999999999/void", officer, url.Values{"reason": {"x"}}), http.StatusNotFound)
}

func TestCataloguesOfPesticidesAndPrices(t *testing.T) {
	server, store, _, p := intakeFixture(t)
	rec := do(server, "GET", "/manage/pesticides", manager, nil)
	mustContain(t, rec, "Anvil 5SC", "Chưa khai") // US, JP, KR have no interval
	mustStatus(t, do(server, "POST", "/manage/pesticides/"+p.ID+"/phis", manager, url.Values{"market_code": {"US"}, "phi_days": {"366"}}), http.StatusUnprocessableEntity)
	mustStatus(t, do(server, "POST", "/manage/pesticides/"+p.ID+"/phis", manager, url.Values{"market_code": {"XX"}, "phi_days": {"3"}}), http.StatusUnprocessableEntity)
	mustStatus(t, do(server, "POST", "/manage/pesticides/"+p.ID+"/phis", manager, url.Values{"market_code": {"US"}, "phi_days": {"30"}}), http.StatusSeeOther)
	if store.intake().pesticides["BT"][0].PHIs["US"] != 30 {
		t.Error("the US interval was not saved")
	}
	mustStatus(t, do(server, "POST", "/manage/pesticides/unknown/phis", manager, url.Values{"market_code": {"US"}, "phi_days": {"3"}}), http.StatusNotFound)
	mustStatus(t, do(server, "POST", "/manage/pesticides", manager, url.Values{"name": {"Mới"}, "markets": {"EU"}, "active": {"on"}}), http.StatusSeeOther)
	rec = do(server, "GET", "/manage/prices?day=2026-11-30", manager, nil)
	mustContain(t, rec, "25.000", "Chưa công bố")
	mustStatus(t, do(server, "POST", "/manage/prices", manager, url.Values{"price_date": {"2026-12-05"}, "market_code": {"VN"}, "grade_code": {"G1"}, "price_vnd": {"1"}}), http.StatusUnprocessableEntity)
	mustStatus(t, do(server, "POST", "/manage/prices", manager, url.Values{"price_date": {"2026-11-30"}, "market_code": {"VN"}, "grade_code": {"G1"}, "price_vnd": {"-1"}}), http.StatusUnprocessableEntity)
}

func TestDefaultGradesAreAddedOnce(t *testing.T) {
	server, store, _ := newTestServer(t)
	mustContain(t, do(server, "GET", "/manage/prices", manager, nil), "Thêm bốn loại thường dùng")
	mustStatus(t, do(server, "POST", "/manage/grades/defaults", manager, url.Values{}), http.StatusSeeOther)
	mustStatus(t, do(server, "POST", "/manage/grades/defaults", manager, url.Values{}), http.StatusSeeOther)
	if n := len(store.intake().grades["BT"]); n != 4 {
		t.Errorf("grades = %d", n)
	}
}
