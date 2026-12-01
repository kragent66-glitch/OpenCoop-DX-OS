// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"net/http"
	"net/url"
	"testing"
)

func orchardForm(code string) url.Values {
	return url.Values{"code": {code}, "name": {"Vườn " + code}, "variety": {"white"}, "pillar_count": {"1200"},
		"area_m2": {"5000"}, "planted_year": {"2020"}}
}

func TestOrchardIsSavedWithItsGrowingArea(t *testing.T) {
	server, store, _ := newTestServer(t)
	_ = store.SaveGrowingArea(bg, "BT", GrowingArea{Code: "BT-HTN-001", ValidFrom: day("2026-01-01"), ValidTo: day("2027-01-01")})
	form := orchardForm("A")
	form.Set("puc_code", "BT-HTN-001")
	form.Set("household_id", "hh-1")
	rec := do(server, "POST", "/manage/orchards", manager, form)
	mustStatus(t, rec, http.StatusSeeOther)
	if rec.Header().Get("Location") != "/apps/dragon-fruit/field/orchards/A" {
		t.Errorf("location = %q", rec.Header().Get("Location"))
	}
	o := store.orchards["BT"]["A"]
	if o.PillarCount != 1200 || o.Variety != "white" || o.PUCID != store.areas["BT"]["BT-HTN-001"].ID || o.HouseholdID != "hh-1" {
		t.Errorf("orchard = %+v", o)
	}
}

func TestOrchardFormIsChecked(t *testing.T) {
	server, _, _ := newTestServer(t)
	for name, change := range map[string][2]string{
		"bad code":         {"code", "A B"},
		"no name":          {"name", ""},
		"no pillars":       {"pillar_count", "0"},
		"too many pillars": {"pillar_count", "100001"},
		"odd variety":      {"variety", "purple"},
		"future year":      {"planted_year", "2027"},
		"negative area":    {"area_m2", "-1"},
		"unknown puc":      {"puc_code", "NOPE"},
	} {
		form := orchardForm("A")
		form.Set(change[0], change[1])
		if rec := do(server, "POST", "/manage/orchards", manager, form); rec.Code != http.StatusUnprocessableEntity {
			t.Errorf("%s: status %d", name, rec.Code)
		}
	}
}

func TestOrchardListShowsHouseholdsToTheOfficeOnly(t *testing.T) {
	server, store, core := newTestServer(t)
	core.households = []Household{{ID: "hh-1", Name: "Hộ Nguyễn Văn A"}}
	_ = store.SaveOrchard(bg, "BT", Orchard{Code: "A", Name: "Vườn A", HouseholdID: "hh-1", PillarCount: 10, Variety: "red", PlantedYear: 2020})
	rec := do(server, "GET", "/field/orchards", manager, nil)
	mustContain(t, rec, "Hộ Nguyễn Văn A", "variety-red", "Ruột đỏ")
	if core.householdRole[0] != "manager" {
		t.Errorf("hasura role = %v", core.householdRole)
	}
	rec = do(server, "GET", "/field/orchards", farmer, nil)
	mustStatus(t, rec, http.StatusOK)
	mustContain(t, rec, "Vườn A")
	mustNotContain(t, rec, "Hộ Nguyễn Văn A", "Thêm hoặc sửa vườn")
	if len(core.householdRole) != 1 {
		t.Error("the farmer's page asked the core for households")
	}
	core.householdErr = errNoCore
	rec = do(server, "GET", "/field/orchards", officer, nil)
	mustStatus(t, rec, http.StatusOK)
	mustContain(t, rec, "hh-1", "Chưa lấy được danh sách hộ")
}

func TestOrchardsOfAnotherCooperativeAreNotFound(t *testing.T) {
	server, store, _ := newTestServer(t)
	_ = store.SaveOrchard(bg, "TC", Orchard{Code: "A", Name: "Vườn của HTX khác", PillarCount: 10, Variety: "red", PlantedYear: 2020})
	mustStatus(t, do(server, "GET", "/field/orchards/A", manager, nil), http.StatusNotFound)
	mustStatus(t, do(server, "POST", "/manage/orchards/A/deactivate", manager, url.Values{}), http.StatusNotFound)
	mustNotContain(t, do(server, "GET", "/field/orchards", manager, nil), "Vườn của HTX khác")
}

func newOrchard(t *testing.T, store *fakeStore, code string, pillars int) Orchard {
	t.Helper()
	_ = store.SaveOrchard(bg, "BT", Orchard{Code: code, Name: "Vườn " + code, HouseholdID: "hh-f1", PillarCount: pillars, Variety: "white", PlantedYear: 2020})
	return store.orchards["BT"][code]
}

func cycleForm(code, kind string) url.Values {
	return url.Values{"cycle_code": {code}, "kind": {kind}, "bloom_on": {"2026-11-20"}, "expected_harvest_on": {"2026-12-25"}, "estimated_kg": {"3000"}}
}

func TestSeveralCyclesCanBeOpenOnOneOrchard(t *testing.T) {
	server, store, _ := newTestServer(t)
	orchard := newOrchard(t, store, "A", 1200)
	mustStatus(t, do(server, "POST", "/manage/orchards/A/cycles", manager, cycleForm("D1", "NATURAL")), http.StatusSeeOther)
	mustStatus(t, do(server, "POST", "/manage/orchards/A/cycles", manager, cycleForm("D2", "LIGHTING")), http.StatusSeeOther)
	cycles, _ := store.ListCycles(bg, "BT", orchard.ID)
	if len(cycles) != 2 || cycles[0].Status != "OPEN" || cycles[1].Status != "OPEN" {
		t.Fatalf("cycles = %+v", cycles)
	}
	mustStatus(t, do(server, "POST", "/manage/orchards/A/cycles", manager, cycleForm("D1", "NATURAL")), http.StatusConflict)
	rec := do(server, "GET", "/field/orchards/A", farmer, nil)
	mustContain(t, rec, "D1", "D2", "Tự nhiên", "Chong đèn")
}

func TestCycleFormIsChecked(t *testing.T) {
	server, store, _ := newTestServer(t)
	newOrchard(t, store, "A", 100)
	for name, change := range map[string][2]string{
		"odd kind":          {"kind", "MOON"},
		"harvest first":     {"expected_harvest_on", "2026-11-01"},
		"harvest too late":  {"expected_harvest_on", "2027-12-01"},
		"bloom far ahead":   {"bloom_on", "2027-06-01"},
		"negative estimate": {"estimated_kg", "-5"},
	} {
		form := cycleForm("D1", "NATURAL")
		form.Set(change[0], change[1])
		if rec := do(server, "POST", "/manage/orchards/A/cycles", manager, form); rec.Code != http.StatusUnprocessableEntity {
			t.Errorf("%s: status %d", name, rec.Code)
		}
	}
	_ = store.DeactivateOrchard(bg, "BT", "A")
	mustStatus(t, do(server, "POST", "/manage/orchards/A/cycles", manager, cycleForm("D1", "NATURAL")), http.StatusUnprocessableEntity)
}

func TestCycleMovesForwardOnly(t *testing.T) {
	server, store, _ := newTestServer(t)
	orchard := newOrchard(t, store, "A", 100)
	mustStatus(t, do(server, "POST", "/manage/orchards/A/cycles", manager, cycleForm("D1", "NATURAL")), http.StatusSeeOther)
	for _, want := range []string{"HARVESTING", "CLOSED"} {
		mustStatus(t, do(server, "POST", "/manage/orchards/A/cycles/D1/advance", officer, url.Values{}), http.StatusSeeOther)
		if cycles, _ := store.ListCycles(bg, "BT", orchard.ID); cycles[0].Status != want {
			t.Fatalf("status = %s, want %s", cycles[0].Status, want)
		}
	}
	mustStatus(t, do(server, "POST", "/manage/orchards/A/cycles/D1/advance", officer, url.Values{}), http.StatusConflict)
	mustStatus(t, do(server, "POST", "/manage/orchards/A/cycles/NOPE/advance", officer, url.Values{}), http.StatusNotFound)
}

func lightingForm(cycle string) url.Values {
	return url.Values{"cycle_code": {cycle}, "started_on": {"2026-11-25"}, "nights": {"1"}, "pillars_lit": {"400"},
		"kwh_consumed": {"120"}, "electricity_cost_vnd": {"360000"}, "advanced_by_htx": {"on"}}
}

func TestLightingIsRecordedOnALightingCycle(t *testing.T) {
	server, store, _ := newTestServer(t)
	newOrchard(t, store, "A", 1200)
	mustStatus(t, do(server, "POST", "/manage/orchards/A/cycles", manager, cycleForm("D1", "NATURAL")), http.StatusSeeOther)
	mustStatus(t, do(server, "POST", "/manage/orchards/A/cycles", manager, cycleForm("D2", "LIGHTING")), http.StatusSeeOther)
	// The farmer records the night; only the office can say the cooperative paid the electricity.
	mustStatus(t, do(server, "POST", "/field/orchards/A/lighting", farmer, lightingForm("D2")), http.StatusSeeOther)
	mustStatus(t, do(server, "POST", "/field/orchards/A/lighting", officer, lightingForm("D2")), http.StatusSeeOther)
	logs := store.lighting["BT"]
	if len(logs) != 2 || logs[0].AdvancedByHTX || !logs[1].AdvancedByHTX || logs[0].RecordedBySub != "f1" || logs[0].CostVND != 360000 {
		t.Fatalf("logs = %+v", logs)
	}
	rec := do(server, "GET", "/field/orchards/A", manager, nil)
	mustContain(t, rec, "720.000 đồng", "HTX ứng trước 360.000 đồng", "240.0 kWh")
}

func TestLightingFormIsChecked(t *testing.T) {
	server, store, _ := newTestServer(t)
	orchard := newOrchard(t, store, "A", 1200)
	mustStatus(t, do(server, "POST", "/manage/orchards/A/cycles", manager, cycleForm("D1", "NATURAL")), http.StatusSeeOther)
	mustStatus(t, do(server, "POST", "/manage/orchards/A/cycles", manager, cycleForm("D2", "LIGHTING")), http.StatusSeeOther)
	for name, form := range map[string]url.Values{
		"natural cycle":   lightingForm("D1"),
		"unknown cycle":   lightingForm("D9"),
		"more pillars":    func() url.Values { f := lightingForm("D2"); f.Set("pillars_lit", "1201"); return f }(),
		"future start":    func() url.Values { f := lightingForm("D2"); f.Set("started_on", "2026-12-01"); return f }(),
		"no nights":       func() url.Values { f := lightingForm("D2"); f.Set("nights", "0"); return f }(),
		"fractional dong": func() url.Values { f := lightingForm("D2"); f.Set("electricity_cost_vnd", "1.5"); return f }(),
		"negative kwh":    func() url.Values { f := lightingForm("D2"); f.Set("kwh_consumed", "-1"); return f }(),
	} {
		if rec := do(server, "POST", "/field/orchards/A/lighting", officer, form); rec.Code != http.StatusUnprocessableEntity {
			t.Errorf("%s: status %d", name, rec.Code)
		}
	}
	_, _ = store.SetCycleStatus(bg, "BT", orchard.ID, "D2", "CLOSED")
	mustStatus(t, do(server, "POST", "/field/orchards/A/lighting", officer, lightingForm("D2")), http.StatusUnprocessableEntity)
}

func TestVietGAPCertificateOfAnOrchard(t *testing.T) {
	server, store, core := newTestServer(t)
	newOrchard(t, store, "A", 10)
	mustStatus(t, upload(server, "/manage/orchards/A/certificate", officer, "vietgap.pdf", pdfBytes), http.StatusOK)
	if store.orchards["BT"]["A"].VietGAPFileKey == "" || core.uploads[0].name != "vietgap-A.pdf" {
		t.Errorf("key = %q, uploads = %+v", store.orchards["BT"]["A"].VietGAPFileKey, core.uploads)
	}
	mustStatus(t, upload(server, "/manage/orchards/A/certificate", farmer, "vietgap.pdf", pdfBytes), http.StatusForbidden)
}

func TestDashboardCards(t *testing.T) {
	server, store, _ := newTestServer(t)
	newOrchard(t, store, "A", 1200)
	newOrchard(t, store, "B", 800)
	mustStatus(t, do(server, "POST", "/manage/orchards/A/cycles", manager, cycleForm("D1", "NATURAL")), http.StatusSeeOther)
	rec := do(server, "GET", "/dashboards/overview", officer, nil)
	mustStatus(t, rec, http.StatusOK)
	var answer struct {
		Cards []struct {
			Label  string `json:"label_vi"`
			Value  any    `json:"value"`
			Status string `json:"status"`
			Href   string `json:"href"`
		} `json:"cards"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &answer); err != nil {
		t.Fatal(err)
	}
	values := map[string]any{}
	for _, c := range answer.Cards {
		values[c.Label] = c.Value
		if len([]rune(c.Label)) > 40 || c.Href == "" || c.Status == "" {
			t.Errorf("card out of the contract: %+v", c)
		}
	}
	if values["Vườn đang canh tác"] != 2.0 || values["Tổng số trụ"] != 2000.0 || values["Đợt hoa chưa đóng"] != 1.0 {
		t.Errorf("cards = %v", values)
	}
}
