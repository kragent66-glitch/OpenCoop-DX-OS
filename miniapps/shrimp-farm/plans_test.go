// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/url"
	"testing"
)

// twoPondsOnOneCanal: A1 and A2 on canal K1, B1 on canal K2, C1 on no canal. testNow is 30 November 2026.
func twoPondsOnOneCanal(t *testing.T) (*Server, *fakeStore, *fakeCore) {
	t.Helper()
	server, store, core := newTestServer(t)
	ctx := context.Background()
	_ = store.SaveCanal(ctx, "ST", CanalRoute{Code: "K1", Name: "Kênh 1", IntakeStatus: IntakeOpen})
	_ = store.SaveCanal(ctx, "ST", CanalRoute{Code: "K2", Name: "Kênh 2", IntakeStatus: IntakeOpen})
	_ = store.SavePond(ctx, "ST", Pond{Code: "A1", Name: "Ao 1", CanalCode: "K1"})
	_ = store.SavePond(ctx, "ST", Pond{Code: "A2", Name: "Ao 2", CanalCode: "K1", FarmingMode: ModeExtensive})
	_ = store.SavePond(ctx, "ST", Pond{Code: "B1", Name: "Ao 3", CanalCode: "K2"})
	_ = store.SavePond(ctx, "ST", Pond{Code: "C1", Name: "Ao 4"})
	return server, store, core
}

func planForm(pond, from, to, stock string) url.Values {
	return url.Values{"pond_code": {pond}, "season_code": {"2027-V1"}, "intake_from": {from}, "intake_to": {to}, "stock_on": {stock}, "seed_quantity": {"200000"}}
}

func TestPlansOfOneCanalMustTakeWaterOnDifferentDays(t *testing.T) {
	server, store, _ := twoPondsOnOneCanal(t)
	mustStatus(t, do(server, "POST", "/plans", managerST, planForm("A1", "2026-12-10", "2026-12-14", "2026-12-20")), 303)
	// The last day of A1's window is the first of A2's: both ends count, so this clashes.
	rec := do(server, "POST", "/plans", managerST, planForm("A2", "2026-12-14", "2026-12-16", "2026-12-22"))
	mustStatus(t, rec, 409)
	contains(t, rec, "Trùng lịch lấy nước", "ao A1", "10/12/2026", "14/12/2026")
	// A window after A1's passes, and a pond on another canal may take water on the same days as A1.
	mustStatus(t, do(server, "POST", "/plans", officerST, planForm("A2", "2026-12-15", "2026-12-16", "2026-12-22")), 303)
	mustStatus(t, do(server, "POST", "/plans", managerST, planForm("B1", "2026-12-10", "2026-12-14", "2026-12-20")), 303)
	if n := len(store.plans["ST"]); n != 3 {
		t.Fatalf("plans = %d, want 3", n)
	}
	if p := store.plans["ST"][0]; p.CreatedBySub != "u1" || p.SeedQuantity != 200000 || p.SeasonCode != "2027-V1" {
		t.Errorf("plan = %+v", p)
	}
}

func TestACancelledPlanFreesItsDays(t *testing.T) {
	server, store, _ := twoPondsOnOneCanal(t)
	mustStatus(t, do(server, "POST", "/plans", managerST, planForm("A1", "2026-12-10", "2026-12-14", "2026-12-20")), 303)
	id := store.plans["ST"][0].ID
	mustStatus(t, do(server, "POST", "/plans/"+id+"/cancel", managerST, url.Values{}), 303)
	mustStatus(t, do(server, "POST", "/plans", managerST, planForm("A2", "2026-12-12", "2026-12-13", "2026-12-20")), 303)
	// A second cancel of the same plan finds nothing to cancel.
	mustStatus(t, do(server, "POST", "/plans/"+id+"/cancel", managerST, url.Values{}), 409)
	mustStatus(t, do(server, "POST", "/plans/not-an-id/cancel", managerST, url.Values{}), 404)
}

func TestPlanNeedsACanalAndAnActivePond(t *testing.T) {
	server, store, _ := twoPondsOnOneCanal(t)
	rec := do(server, "POST", "/plans", managerST, planForm("C1", "2026-12-10", "2026-12-14", "2026-12-20"))
	mustStatus(t, rec, 422)
	contains(t, rec, "Ao chưa gắn tuyến kênh")
	_ = store.DeactivatePond(context.Background(), "ST", "B1")
	mustStatus(t, do(server, "POST", "/plans", managerST, planForm("B1", "2026-12-10", "2026-12-14", "2026-12-20")), 422)
	mustStatus(t, do(server, "POST", "/plans", managerST, planForm("Z9", "2026-12-10", "2026-12-14", "2026-12-20")), 422)
	if len(store.plans["ST"]) != 0 {
		t.Errorf("plans = %+v", store.plans)
	}
}

func TestPlanFormRefusesBadDatesAndNumbers(t *testing.T) {
	server, store, _ := twoPondsOnOneCanal(t)
	bad := []url.Values{
		planForm("A1", "2026-11-29", "2026-12-01", "2026-12-05"), // starts before today
		planForm("A1", "2026-12-10", "2026-12-09", "2026-12-20"), // ends before it starts
		planForm("A1", "2026-12-10", "2027-01-09", "2027-01-10"), // 31 days of intake
		planForm("A1", "2026-12-10", "2026-12-14", "2026-12-09"), // stocks before the water
		planForm("A1", "2029-01-01", "2029-01-02", "2029-01-03"), // more than two years ahead
		planForm("A1", "10/12/2026", "2026-12-14", "2026-12-20"),
		planForm("A1", "2026-12-10", "", "2026-12-20"),
	}
	quantity := planForm("A1", "2026-12-10", "2026-12-14", "2026-12-20")
	quantity.Set("seed_quantity", "0")
	season := planForm("A1", "2026-12-10", "2026-12-14", "2026-12-20")
	season.Set("season_code", "vụ 1")
	bad = append(bad, quantity, season)
	for i, form := range bad {
		rec := do(server, "POST", "/plans", managerST, form)
		if rec.Code != 422 {
			t.Errorf("form %d: status %d, want 422", i, rec.Code)
		}
	}
	if len(store.plans["ST"]) != 0 {
		t.Errorf("a bad plan was saved: %+v", store.plans)
	}
}

func TestFarmerSeesPlansButCannotChangeThem(t *testing.T) {
	server, store, _ := twoPondsOnOneCanal(t)
	mustStatus(t, do(server, "POST", "/plans", managerST, planForm("A2", "2026-12-10", "2026-12-14", "2026-12-20")), 303)
	rec := do(server, "GET", "/plans", farmerST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "A2", "Đợt thả bổ sung", "200.000")
	lacks(t, rec, "Xếp lịch mới", "Huỷ lịch")
	mustStatus(t, do(server, "POST", "/plans", farmerST, planForm("A1", "2026-12-20", "2026-12-21", "2026-12-25")), 403)
	mustStatus(t, do(server, "POST", "/plans/"+store.plans["ST"][0].ID+"/cancel", farmerST, url.Values{}), 403)
}

func TestPlansPageSumsTheSeedOfEachSeason(t *testing.T) {
	server, _, _ := twoPondsOnOneCanal(t)
	mustStatus(t, do(server, "POST", "/plans", managerST, planForm("A1", "2026-12-10", "2026-12-14", "2026-12-20")), 303)
	mustStatus(t, do(server, "POST", "/plans", managerST, planForm("B1", "2026-12-10", "2026-12-14", "2026-12-18")), 303)
	rec := do(server, "GET", "/plans", managerST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Nhu cầu giống theo vụ", "400.000", "18/12/2026", "Xếp lịch mới")
	// The form offers only the active ponds that have a canal.
	contains(t, rec, `value="A1"`, `value="B1"`)
	lacks(t, rec, `value="C1"`)
}

func TestGroupedWritesThousandsWithDots(t *testing.T) {
	for in, want := range map[int]string{0: "0", 999: "999", 1000: "1.000", 460000: "460.000", 100000000: "100.000.000", -1500: "-1.500"} {
		if got := grouped(in); got != want {
			t.Errorf("grouped(%d) = %q, want %q", in, got, want)
		}
	}
	if grouped(int64(1234567)) != "1.234.567" {
		t.Error("int64 is not grouped")
	}
}
