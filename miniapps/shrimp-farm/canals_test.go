// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/url"
	"testing"
)

var (
	officerST = userToken("u2", "Can Bo", "ST", "officer")
	farmerST  = userToken("u3", "Nong Ho", "ST", "farmer")
)

func TestManagerSavesACanalOfTheTokensCooperative(t *testing.T) {
	server, store, _ := newTestServer(t)
	form := url.Values{"code": {"K1"}, "name": {"Kênh Ba Gò"}, "tide_zone": {"Triều cường tháng 10"}, "water_intake_status": {"OPEN"}, "htx_code": {"TC"}}
	mustStatus(t, do(server, "POST", "/canals", managerST, form), 303)
	if c, ok := store.canals["ST"]["K1"]; !ok || c.Name != "Kênh Ba Gò" || c.IntakeStatus != IntakeOpen || c.TideZone != "Triều cường tháng 10" {
		t.Errorf("canals = %+v", store.canals)
	}
	if _, leaked := store.canals["TC"]; leaked {
		t.Error("the form chose the cooperative")
	}
	form.Set("water_intake_status", "BLOCKED_DISEASE")
	mustStatus(t, do(server, "POST", "/canals", officerST, form), 303)
	if store.canals["ST"]["K1"].IntakeStatus != IntakeBlocked {
		t.Error("the officer could not change the intake state")
	}
}

func TestCanalFormRefusesBadInput(t *testing.T) {
	server, store, _ := newTestServer(t)
	bad := []url.Values{
		{"code": {"K/1"}, "name": {"Kênh"}, "water_intake_status": {"OPEN"}},
		{"code": {""}, "name": {"Kênh"}, "water_intake_status": {"OPEN"}},
		{"code": {"K1"}, "name": {""}, "water_intake_status": {"OPEN"}},
		{"code": {"K1"}, "name": {"Kênh"}, "water_intake_status": {"CLOSED"}},
		{"code": {"K1"}, "name": {"Kênh"}},
	}
	for _, form := range bad {
		rec := do(server, "POST", "/canals", managerST, form)
		mustStatus(t, rec, 422)
		contains(t, rec, `role="alert"`)
	}
	if len(store.canals) != 0 {
		t.Errorf("a bad canal was saved: %v", store.canals)
	}
}

func TestFarmerCannotOpenOrChangeCanals(t *testing.T) {
	server, store, _ := newTestServer(t)
	mustStatus(t, do(server, "GET", "/canals", farmerST, nil), 403)
	mustStatus(t, do(server, "POST", "/canals", farmerST, url.Values{"code": {"K1"}, "name": {"Kênh"}, "water_intake_status": {"OPEN"}}), 403)
	if len(store.canals) != 0 {
		t.Error("a farmer saved a canal")
	}
}

func TestCanalListShowsTheActivePondsOfEachCanal(t *testing.T) {
	server, store, _ := newTestServer(t)
	_ = store.SaveCanal(context.Background(), "ST", CanalRoute{Code: "K1", Name: "Kênh 1", IntakeStatus: IntakeAdvisory})
	_ = store.SavePond(context.Background(), "ST", Pond{Code: "A1", Name: "Ao 1", CanalCode: "K1"})
	_ = store.SavePond(context.Background(), "ST", Pond{Code: "A2", Name: "Ao 2", CanalCode: "K1"})
	_ = store.DeactivatePond(context.Background(), "ST", "A2")
	_ = store.SaveCanal(context.Background(), "TC", CanalRoute{Code: "K9", Name: "Kênh của HTX khác", IntakeStatus: IntakeOpen})
	rec := do(server, "GET", "/canals", managerST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Kênh 1", "Khuyến cáo", "A1")
	lacks(t, rec, "A2", "Kênh của HTX khác")
}
