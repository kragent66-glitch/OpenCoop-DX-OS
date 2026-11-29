// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/url"
	"testing"
	"time"
)

func TestLotCode(t *testing.T) {
	cases := []struct {
		htx  string
		date time.Time
		n    int
		want string
	}{
		{"ST", day(2026, 11, 30), 1, "ST-20261130-1"},
		{"ST", day(2026, 1, 5), 12, "ST-20260105-12"},
		{"LB", day(2027, 12, 31), 3, "LB-20271231-3"},
	}
	for _, c := range cases {
		if got := LotCode(c.htx, c.date, c.n); got != c.want {
			t.Errorf("LotCode = %q, want %q", got, c.want)
		}
	}
}

func TestLotsOfADayAreNumberedFromOnePerCooperative(t *testing.T) {
	server, store, _ := newTestServer(t)
	for _, htx := range []string{"ST", "SX"} {
		store.ponds[htx] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	}
	harvest := func(token, date string) {
		form := url.Values{"pond_code": {"A1"}, "harvested_on": {date}, "weight_kg": {"500"}, "size_per_kg": {"60"}}
		mustStatus(t, do(server, "POST", "/harvests", token, form), 303)
	}
	harvest(managerST, "2026-11-30")
	harvest(managerST, "2026-11-30")
	harvest(managerST, "2026-11-29")
	harvest(userToken("m2", "M", "SX", "manager"), "2026-11-30")
	got := []string{}
	for _, h := range store.harvests["ST"] {
		got = append(got, h.LotCode)
	}
	if want := []string{"ST-20261130-1", "ST-20261130-2", "ST-20261129-1"}; !equal(got, want) {
		t.Errorf("ST lots = %v, want %v", got, want)
	}
	if got := store.harvests["SX"][0].LotCode; got != "SX-20261130-1" {
		t.Errorf("SX lot = %q", got)
	}
}

func equal(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestHarvestIsRecordedInTheAuditChainAsTheUser(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	form := url.Values{"pond_code": {"A1"}, "harvested_on": {"2026-11-30"}, "weight_kg": {"480.5"}, "size_per_kg": {"55"}}
	mustStatus(t, do(server, "POST", "/harvests", managerST, form), 303)
	if len(core.audits) != 1 {
		t.Fatalf("audits = %+v", core.audits)
	}
	a := core.audits[0]
	if a.op != "HARVEST_RECORDED" || a.subject != "lot:ST-20261130-1" || a.who.Authorization != managerST || a.who.Htx != "" {
		t.Errorf("audit = %+v", a)
	}
	if a.details["pond_code"] != "A1" || a.details["weight_kg"] != 480.5 || a.details["size_per_kg"] != 55 {
		t.Errorf("details = %+v", a.details)
	}
	for key, value := range a.details {
		if s, ok := value.(string); ok && s == "Quan Ly" {
			t.Errorf("the audit details carry a person's name under %q", key)
		}
	}
}

func TestHarvestIsNotSavedWhenTheAuditCallFails(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	core.failAudit = errNoCore
	form := url.Values{"pond_code": {"A1"}, "harvested_on": {"2026-11-30"}, "weight_kg": {"480"}, "size_per_kg": {"55"}}
	rec := do(server, "POST", "/harvests", managerST, form)
	mustStatus(t, rec, 502)
	contains(t, rec, "chưa lưu lô nào", `role="alert"`)
	if len(store.harvests["ST"]) != 0 {
		t.Error("a lot was kept without its audit event")
	}
	// Trying again after the core is back gives the first number of the day, not the second.
	core.failAudit = nil
	mustStatus(t, do(server, "POST", "/harvests", managerST, form), 303)
	if got := store.harvests["ST"]; len(got) != 1 || got[0].LotCode != "ST-20261130-1" {
		t.Errorf("lots = %+v", got)
	}
}

func TestHarvestRedirectsToTheLotPage(t *testing.T) {
	server, store, _ := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	form := url.Values{"pond_code": {"A1"}, "harvested_on": {"2026-11-30"}, "weight_kg": {"480"}, "size_per_kg": {"55"}, "theme": {"dark"}}
	rec := do(server, "POST", "/harvests?theme=dark", managerST, form)
	mustStatus(t, rec, 303)
	if got := rec.Header().Get("Location"); got != "/apps/shrimp-farm/public/ST/lot/ST-20261130-1?theme=dark" {
		t.Errorf("Location = %q", got)
	}
}

func TestHarvestInputIsValidated(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	store.ponds["TC"] = map[string]Pond{"T1": {Code: "T1", Active: true}}
	ok := url.Values{"pond_code": {"A1"}, "harvested_on": {"2026-11-30"}, "weight_kg": {"480"}, "size_per_kg": {"55"}}
	with := func(k, v string) url.Values {
		form := url.Values{}
		for key, vals := range ok {
			form[key] = vals
		}
		form.Set(k, v)
		return form
	}
	for name, form := range map[string]url.Values{
		"pond of another cooperative": with("pond_code", "T1"),
		"unknown pond":                with("pond_code", "ZZ"),
		"bad pond code":               with("pond_code", "a/b"),
		"future date":                 with("harvested_on", "2026-12-01"),
		"zero weight":                 with("weight_kg", "0"),
		"absurd weight":               with("weight_kg", "10000001"),
		"zero size":                   with("size_per_kg", "0"),
		"size is not a whole number":  with("size_per_kg", "5.5"),
		"size too large":              with("size_per_kg", "1001"),
	} {
		mustStatus(t, do(server, "POST", "/harvests", managerST, form), 422)
		if len(store.harvests["ST"]) != 0 || len(core.audits) != 0 {
			t.Fatalf("%s: a lot or an audit event was written", name)
		}
	}
}

func TestHarvestListShowsOwnLotsOnly(t *testing.T) {
	server, store, _ := newTestServer(t)
	store.harvests["ST"] = []Harvest{{LotCode: "ST-20261130-1", PondCode: "A1", HarvestedOn: day(2026, 11, 30), WeightKg: 480, SizePerKg: 55}}
	store.harvests["TC"] = []Harvest{{LotCode: "TC-20261130-1", PondCode: "Z", HarvestedOn: day(2026, 11, 30), WeightKg: 1, SizePerKg: 1}}
	rec := do(server, "GET", "/harvests", managerST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "ST-20261130-1", "/apps/shrimp-farm/public/ST/lot/ST-20261130-1")
	lacks(t, rec, "TC-20261130-1")
}
