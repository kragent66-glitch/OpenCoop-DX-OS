// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import "testing"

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

func TestDashboardCountsOnlyCurrentAlerts(t *testing.T) {
	server, store, core := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}, "A2": {Code: "A2", Active: true}, "A3": {Code: "A3", Active: true}}
	core.latest = map[string]Latest{"A1": {DissolvedOxygen: old(1)}, "A2": {DissolvedOxygen: old(1), PH: old(9)}} // old, and none for A3
	rec := do(server, "GET", "/dashboards/overview", managerST, nil)
	mustStatus(t, rec, 200)
	var answer struct {
		Cards []struct {
			Label  string  `json:"label_vi"`
			Value  float64 `json:"value"`
			Status string  `json:"status"`
		} `json:"cards"`
	}
	decodeJSON(t, rec, &answer)
	for _, c := range answer.Cards {
		if c.Label == "Ao cần chú ý" && (c.Value != 0 || c.Status != "ok") {
			t.Errorf("card = %+v, want 0 and ok: only a current reading raises an alert", c)
		}
	}
}
