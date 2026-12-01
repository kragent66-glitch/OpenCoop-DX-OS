// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/url"
	"testing"
)

func factsForm(code string, extra map[string]string) url.Values {
	form := url.Values{"code": {code}, "name": {"Ao " + code}, "area_m2": {"1000"}, "facts": {"1"}, "farming_mode": {ModeIntensive}}
	for k, v := range extra {
		form.Set(k, v)
	}
	return form
}

func TestPondFormSavesTheFactsOfQ0(t *testing.T) {
	server, store, core := newTestServer(t)
	core.households = []Household{{ID: "hh1", Name: "Hộ Nguyễn Văn A"}}
	_ = store.SaveCanal(context.Background(), "ST", CanalRoute{Code: "K1", Name: "Kênh 1", IntakeStatus: IntakeOpen})
	form := factsForm("A1", map[string]string{"farming_mode": ModeExtensive, "canal_route_code": "K1", "household_id": "hh1",
		"aquaculture_reg_no": "CM-2026-0012", "vietgap_certified": "on"})
	mustStatus(t, do(server, "POST", "/ponds", managerST, form), 303)
	p := store.ponds["ST"]["A1"]
	if p.FarmingMode != ModeExtensive || p.CanalCode != "K1" || p.HouseholdID != "hh1" || p.RegNo != "CM-2026-0012" || !p.VietGAP {
		t.Errorf("pond = %+v", p)
	}
	if len(core.householdRoles) == 0 || core.householdRoles[0] != "manager" {
		t.Errorf("households read with roles %v, want manager", core.householdRoles)
	}
	rec := do(server, "GET", "/ponds/A1", managerST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Quảng canh cải tiến", "K1: Kênh 1", "Hộ Nguyễn Văn A", "CM-2026-0012", "Đạt")
}

func TestPondFormRefusesAHouseholdTheCallerCannotSee(t *testing.T) {
	server, store, core := newTestServer(t)
	core.households = []Household{{ID: "hh1", Name: "Hộ A"}}
	rec := do(server, "POST", "/ponds", managerST, factsForm("A1", map[string]string{"household_id": "hh-of-another-htx"}))
	mustStatus(t, rec, 422)
	contains(t, rec, "Hộ nuôi không có trong danh sách")
	core.failHouseholds = errNoCore
	rec = do(server, "POST", "/ponds", managerST, factsForm("A1", map[string]string{"household_id": "hh1"}))
	mustStatus(t, rec, 502)
	if len(store.ponds["ST"]) != 0 || len(core.registered) != 0 {
		t.Errorf("a pond was saved or registered: %v %v", store.ponds, core.registered)
	}
}

func TestPondFormRefusesAnUnknownCanalOrMode(t *testing.T) {
	server, store, _ := newTestServer(t)
	for _, extra := range []map[string]string{{"canal_route_code": "K404"}, {"canal_route_code": "K/1"}, {"farming_mode": "SIEU_THAM_CANH"}, {"farming_mode": ""}} {
		mustStatus(t, do(server, "POST", "/ponds", managerST, factsForm("A1", extra)), 422)
	}
	if len(store.ponds["ST"]) != 0 {
		t.Errorf("ponds = %v", store.ponds)
	}
}

func TestAFormWithoutFactsKeepsThem(t *testing.T) {
	// The add form of 0.1.0 (and the e2e story) sends only code, name and area.
	server, store, _ := newTestServer(t)
	until := day(2026, 12, 5)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Name: "Ao 1", Active: true, CanalCode: "K1", HouseholdID: "hh1",
		FarmingMode: ModeExtensive, RegNo: "R1", VietGAP: true, DiseaseLock: true, WithdrawalUntil: &until}}
	mustStatus(t, do(server, "POST", "/ponds", managerST, url.Values{"code": {"A1"}, "name": {"Ao 1 mới"}, "area_m2": {"900"}}), 303)
	p := store.ponds["ST"]["A1"]
	if p.Name != "Ao 1 mới" || p.CanalCode != "K1" || p.HouseholdID != "hh1" || p.FarmingMode != ModeExtensive || p.RegNo != "R1" || !p.VietGAP {
		t.Errorf("pond = %+v", p)
	}
	if !p.DiseaseLock || p.WithdrawalUntil == nil || !p.WithdrawalUntil.Equal(until) {
		t.Errorf("the gate columns changed: %+v", p)
	}
	mustStatus(t, do(server, "POST", "/ponds", managerST, url.Values{"code": {"N1"}, "name": {"Ao mới"}, "area_m2": {"10"}}), 303)
	if p := store.ponds["ST"]["N1"]; p.FarmingMode != ModeIntensive || p.CanalCode != "" {
		t.Errorf("new pond = %+v", p)
	}
}

func TestHouseholdIsKeptWhenTheCoreDoesNotAnswer(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Name: "Ao 1", Active: true, HouseholdID: "hh1", FarmingMode: ModeIntensive}}
	core.failHouseholds = errNoCore
	rec := do(server, "GET", "/ponds/A1", managerST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Chưa đọc được từ lõi", "hộ nuôi giữ nguyên")
	lacks(t, rec, `name="household_id"`)
	// The edit form then sends no household_id, and the pond keeps its household.
	mustStatus(t, do(server, "POST", "/ponds", managerST, factsForm("A1", nil)), 303)
	if store.ponds["ST"]["A1"].HouseholdID != "hh1" {
		t.Errorf("household lost: %+v", store.ponds["ST"]["A1"])
	}
}

func TestPondCannotLeaveItsCanalWhilePlansAreOpen(t *testing.T) {
	server, store, _ := twoPondsOnOneCanal(t)
	mustStatus(t, do(server, "POST", "/plans", managerST, planForm("A1", "2026-12-10", "2026-12-14", "2026-12-20")), 303)
	rec := do(server, "POST", "/ponds", managerST, factsForm("A1", map[string]string{"canal_route_code": "K2"}))
	mustStatus(t, rec, 409)
	contains(t, rec, "Huỷ các lịch đó trước khi đổi tuyến kênh")
	if store.ponds["ST"]["A1"].CanalCode != "K1" {
		t.Error("the canal changed")
	}
	// Same canal: the other facts can change.
	mustStatus(t, do(server, "POST", "/ponds", managerST, factsForm("A1", map[string]string{"canal_route_code": "K1", "aquaculture_reg_no": "R9"})), 303)
	store.plans["ST"][0].Status = PlanCancelled
	mustStatus(t, do(server, "POST", "/ponds", managerST, factsForm("A1", map[string]string{"canal_route_code": "K2"})), 303)
}

func TestPondPageShowsTheGateColumnsReadOnly(t *testing.T) {
	server, store, _ := newTestServer(t)
	until := day(2026, 12, 5)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Name: "Ao 1", Active: true, FarmingMode: ModeIntensive, DiseaseLock: true, WithdrawalUntil: &until}}
	rec := do(server, "GET", "/ponds/A1", farmerST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Đang khoá, không xả nước", "05/12/2026", "Thâm canh")
	lacks(t, rec, `name="disease_lock"`, `name="withdrawal_until"`, `name="facts"`)
}
