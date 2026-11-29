// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/url"
	"testing"
)

var managerST = userToken("u1", "Quan Ly", "ST", "manager")

func TestCreatePondRegistersInTheCoreAsTheUser(t *testing.T) {
	server, store, core := newTestServer(t)
	// A cooperative in the form is ignored: the pond belongs to the cooperative of the token.
	form := url.Values{"code": {"A1"}, "name": {"Ao 1"}, "area_m2": {"1200"}, "htx_code": {"TC"}}
	mustStatus(t, do(server, "POST", "/ponds", managerST, form), 303)
	if p, ok := store.ponds["ST"]["A1"]; !ok || p.Name != "Ao 1" || p.AreaM2 != 1200 || !p.Active {
		t.Errorf("store = %+v", store.ponds)
	}
	if _, leaked := store.ponds["TC"]; leaked {
		t.Error("the form chose the cooperative")
	}
	if len(core.registered) != 1 || core.registered[0] != "user:A1" {
		t.Errorf("registered = %v", core.registered)
	}
}

func TestCreatePondRefusesBadInputBeforeAnyCall(t *testing.T) {
	server, store, core := newTestServer(t)
	bad := []url.Values{
		{"code": {"a/b"}, "name": {"Ao"}, "area_m2": {"10"}},
		{"code": {"a+b"}, "name": {"Ao"}, "area_m2": {"10"}},
		{"code": {"#"}, "name": {"Ao"}, "area_m2": {"10"}},
		{"code": {""}, "name": {"Ao"}, "area_m2": {"10"}},
		{"code": {"abcdefghijabcdefghijabcdefghijabcdefghijX"}, "name": {"Ao"}, "area_m2": {"10"}}, // 41 characters
		{"code": {"A1"}, "name": {""}, "area_m2": {"10"}},
		{"code": {"A1"}, "name": {"Ao"}, "area_m2": {"-5"}},
		{"code": {"A1"}, "name": {"Ao"}, "area_m2": {"x"}},
	}
	for _, form := range bad {
		rec := do(server, "POST", "/ponds", managerST, form)
		mustStatus(t, rec, 422)
		contains(t, rec, "role=\"alert\"")
	}
	if len(core.registered) != 0 || len(store.ponds) != 0 {
		t.Errorf("a bad pond reached the core or the store: %v %v", core.registered, store.ponds)
	}
}

func TestPondDetailRefusesAnInvalidCodeWithoutCallingTheCore(t *testing.T) {
	server, _, core := newTestServer(t)
	rec := do(server, "GET", "/ponds/a%2Fb", managerST, nil)
	mustStatus(t, rec, 404)
	if len(core.readingCall) != 0 {
		t.Error("the core was called")
	}
}

func TestPondListShowsStatusFromCoreReadings(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Name: "Ao 1", Active: true}, "A2": {Code: "A2", Name: "Ao 2", Active: true}}
	store.ponds["TC"] = map[string]Pond{"Z9": {Code: "Z9", Name: "Ao khac HTX", Active: true}}
	core.latest = map[string]Latest{"A1": {DissolvedOxygen: f(3.1)}, "A2": {DissolvedOxygen: f(6), PH: f(8)}}
	rec := do(server, "GET", "/ponds", managerST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Ao 1", "Ao 2", "Cảnh báo", "Ổn định")
	lacks(t, rec, "Ao khac HTX")
}

func TestPondListSurvivesACoreThatDoesNotAnswer(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Name: "Ao 1", Active: true}}
	core.failLatest = errNoCore
	rec := do(server, "GET", "/ponds", managerST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Ao 1", "Chưa lấy được số đo")
}

func TestPondDetailSummarisesTheLastDay(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Name: "Ao 1", AreaM2: 900, Active: true}}
	core.readings = map[string][]Reading{"A1/dissolved_oxygen": {{Value: 5.5, TS: testNow}, {Value: 3.5, TS: testNow}}}
	rec := do(server, "GET", "/ponds/A1", managerST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Ao 1", "Oxy hòa tan", "5.5", "3.5", "4.5")
}

func TestPondDetailOfAnotherCooperativeIsNotFound(t *testing.T) {
	server, store, _ := newTestServer(t)
	store.ponds["TC"] = map[string]Pond{"A1": {Code: "A1", Name: "Ao cua TC", Active: true}}
	mustStatus(t, do(server, "GET", "/ponds/A1", managerST, nil), 404)
}

func TestDeactivatePondStopsTheEntity(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Name: "Ao 1", Active: true}}
	mustStatus(t, do(server, "POST", "/ponds/A1/deactivate", managerST, url.Values{}), 303)
	if store.ponds["ST"]["A1"].Active || len(core.retired) != 1 || core.retired[0] != "user:A1" {
		t.Errorf("active = %v, retired = %v", store.ponds["ST"]["A1"].Active, core.retired)
	}
	// A farmer cannot, and a pond of another cooperative is not found.
	mustStatus(t, do(server, "POST", "/ponds/A1/deactivate", userToken("f1", "N", "ST", "farmer"), url.Values{}), 403)
	mustStatus(t, do(server, "POST", "/ponds/A1/deactivate", userToken("m1", "N", "TC", "manager"), url.Values{}), 404)
}

func TestDashboardCards(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{
		"A1": {Code: "A1", Active: true}, "A2": {Code: "A2", Active: true}, "B1": {Code: "B1", Active: true}, "Z": {Code: "Z", Active: false},
	}
	core.latest = map[string]Latest{"A1": {DissolvedOxygen: f(2)}, "A2": {PH: f(9)}, "B1": {DissolvedOxygen: f(6)}, "Z": {DissolvedOxygen: f(1)}}
	store.harvests["ST"] = []Harvest{
		{LotCode: "ST-20261110-1", HarvestedOn: day(2026, 11, 10), WeightKg: 100},
		{LotCode: "ST-20261129-1", HarvestedOn: day(2026, 11, 29), WeightKg: 250.5},
		{LotCode: "ST-20261031-1", HarvestedOn: day(2026, 10, 31), WeightKg: 999},
	}
	rec := do(server, "GET", "/dashboards/overview", managerST, nil)
	mustStatus(t, rec, 200)
	var answer struct {
		Cards []struct {
			Label  string `json:"label_vi"`
			Value  any    `json:"value"`
			Unit   string `json:"unit"`
			Status string `json:"status"`
			Href   string `json:"href"`
		} `json:"cards"`
	}
	decodeJSON(t, rec, &answer)
	want := map[string]any{"Ao đang nuôi": 3.0, "Ao cần chú ý": 2.0, "Thu hoạch tháng này": 350.5, "Lô tháng này": 2.0}
	if len(answer.Cards) != len(want) {
		t.Fatalf("cards = %+v", answer.Cards)
	}
	for _, c := range answer.Cards {
		if v, ok := want[c.Label]; !ok || c.Value != v {
			t.Errorf("card %q = %v, want %v", c.Label, c.Value, v)
		}
		if len(c.Label) > 40 || c.Href == "" || c.Href[0] != '/' {
			t.Errorf("card %+v breaks the contract", c)
		}
	}
	for _, c := range answer.Cards {
		if c.Label == "Ao cần chú ý" && c.Status != "alert" {
			t.Errorf("a pond in alert must turn its card to alert, got %q", c.Status)
		}
	}
}
