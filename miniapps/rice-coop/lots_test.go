// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/json"
	"net/url"
	"strings"
	"testing"
)

func lotForm(day, kg string) url.Values {
	return url.Values{"season_code": {"DX2627"}, "plot_code": {"R1"}, "harvested_on": {day}, "weight_kg": {kg}, "moisture_pct": {"14.5"}}
}

func TestALotIsAuditedAndEmitsOneEventWithoutNamesOrMoney(t *testing.T) {
	server, store, core := seeded(t)
	mustStatus(t, do(server, "POST", "/lots", officer, lotForm("2026-12-01", "4200")), 303)
	lots, _ := store.Lots(context.Background(), "MX", 10)
	if len(lots) != 1 || lots[0].Code != "R1-261201-1" || lots[0].WeightKg != 4200 || lots[0].MoisturePct == nil || *lots[0].MoisturePct != 14.5 || lots[0].RecordedBySub != "o1" {
		t.Fatalf("lots = %+v", lots)
	}
	if len(core.audits) != 1 || core.audits[0].Op != "RICE_LOT_RECORDED" || core.audits[0].Subject != "lot:R1-261201-1" || core.audits[0].Details["weight_kg"] != 4200 {
		t.Fatalf("audits = %+v", core.audits)
	}
	if len(core.events) != 1 || core.events[0].Topic != "harvest_lot.recorded" || core.events[0].Subject != "harvest_lot:R1-261201-1" {
		t.Fatalf("events = %+v", core.events)
	}
	p := core.events[0].Payload
	if len(p) != 5 || p["lot_code"] != "R1-261201-1" || p["season_code"] != "DX2627" || p["plot_code"] != "R1" || p["household_id"] != "hh1" || p["weight_kg"] != 4200 {
		t.Errorf("payload = %v", p)
	}
	raw, _ := json.Marshal(p)
	if len(raw) >= 4096 || strings.Contains(string(raw), "Cán Bộ") || strings.Contains(string(raw), "o1") {
		t.Errorf("payload leaks or is big: %s", raw)
	}
	// the HARVEST stage of the planting is done
	_, _, stages, _, _ := store.Season(context.Background(), "MX", "DX2627")
	for _, s := range stages {
		if s.Stage == "HARVEST" && s.DoneOn != "2026-12-01" {
			t.Errorf("HARVEST = %+v", s)
		}
	}
	// a second lot the same day is the next number
	mustStatus(t, do(server, "POST", "/lots", officer, lotForm("2026-12-01", "100")), 303)
	contains(t, do(server, "GET", "/lots", officer, nil), "R1-261201-2", "R1-261201-1")
}

func TestALotInAClosedSeasonIs409(t *testing.T) {
	server, store, core := seeded(t)
	if err := store.CloseSeason(context.Background(), "MX", "DX2627"); err != nil {
		t.Fatal(err)
	}
	mustStatus(t, do(server, "POST", "/lots", officer, lotForm("2026-12-01", "100")), 409)
	if lots, _ := store.Lots(context.Background(), "MX", 10); len(lots) != 0 || len(core.audits) != 0 || len(core.events) != 0 {
		t.Errorf("lots %d, audits %d, events %d", len(lots), len(core.audits), len(core.events))
	}
}

func TestLotWindowAndValues(t *testing.T) {
	server, _, _ := seeded(t)
	mustStatus(t, do(server, "POST", "/lots", officer, lotForm("2026-11-24", "100")), 303) // 7 days back
	rec := do(server, "POST", "/lots", officer, lotForm("2026-11-23", "100"))
	mustStatus(t, rec, 400)
	contains(t, rec, "Ngày thu hoạch phải từ 24/11/2026 đến 01/12/2026.")
	mustStatus(t, do(server, "POST", "/lots", officer, lotForm("2026-12-02", "100")), 400)
	for _, mutate := range []func(url.Values){
		func(f url.Values) { f.Set("weight_kg", "0") },
		func(f url.Values) { f.Set("weight_kg", "200001") },
		func(f url.Values) { f.Set("weight_kg", "many") },
		func(f url.Values) { f.Set("moisture_pct", "4.9") },
		func(f url.Values) { f.Set("moisture_pct", "40.1") },
		func(f url.Values) { f.Set("moisture_pct", "wet") },
		func(f url.Values) { f.Set("plot_code", "R2") }, // not planted
	} {
		form := lotForm("2026-12-01", "100")
		mutate(form)
		mustStatus(t, do(server, "POST", "/lots", officer, form), 400)
	}
	// the moisture is optional
	form := lotForm("2026-12-01", "100")
	form.Del("moisture_pct")
	mustStatus(t, do(server, "POST", "/lots", officer, form), 303)
}

func TestCoreFailureRollsTheLotBack(t *testing.T) {
	for name, set := range map[string]func(*fakeCore){
		"audit":  func(c *fakeCore) { c.failAudit = errNoCore },
		"event":  func(c *fakeCore) { c.failEvents = errNoCore },
		"hanged": func(c *fakeCore) { c.slow = true },
	} {
		server, store, core := seeded(t)
		set(core)
		saved := coreHookTimeout
		coreHookTimeout = 50 * 1000 * 1000 // 50 ms
		rec := do(server, "POST", "/lots", officer, lotForm("2026-12-01", "100"))
		coreHookTimeout = saved
		if rec.Code != 502 || !strings.Contains(rec.Body.String(), "Lõi chưa nhận được, chưa ghi; thử lại") {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body.String())
		}
		if lots, _ := store.Lots(context.Background(), "MX", 10); len(lots) != 0 {
			t.Errorf("%s: a lot survived: %+v", name, lots)
		}
		_, _, stages, _, _ := store.Season(context.Background(), "MX", "DX2627")
		for _, s := range stages {
			if s.Stage == "HARVEST" && s.DoneOn != "" {
				t.Errorf("%s: HARVEST was marked done", name)
			}
		}
	}
}
