// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/json"
	"testing"
)

func TestDashboardCards(t *testing.T) {
	server, store, _ := seededDemo(t)
	rec := doJSON(server, "GET", "/dashboards/overview", officer, "")
	mustStatus(t, rec, 200)
	var answer struct {
		Cards []card `json:"cards"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &answer); err != nil {
		t.Fatal(err)
	}
	if len(answer.Cards) != 4 {
		t.Fatalf("cards = %+v", answer.Cards)
	}
	byLabel := map[string]card{}
	for _, c := range answer.Cards {
		if n := len([]rune(c.Label)); n < 1 || n > 40 {
			t.Errorf("label %q has %d characters", c.Label, n)
		}
		if s, ok := c.Value.(string); ok && len(s) > 20 {
			t.Errorf("value %q is too long", s)
		}
		byLabel[c.Label] = c
	}
	// 4 plots; 2 AWD plots both read in the last 7 days; stages due in 7 days (R2 tillering tomorrow, R3 and R1 stages later); 0 kg in the open season
	if byLabel["Thửa đang hoạt động"].Value != float64(4) || byLabel["Thửa AWD có số đo trong 7 ngày"].Value != "2/2" || byLabel["Kg thu của vụ đang mở"].Value != float64(0) {
		t.Errorf("cards = %+v", answer.Cards)
	}
	if c := byLabel["Mốc thời vụ trong 7 ngày"]; c.Value.(float64) < 1 || c.Status != "warn" {
		t.Errorf("stages card = %+v", c)
	}
	// a lot in the open season shows in kg; the closed season's lot does not
	if _, err := store.AddLot(context.Background(), "MX", LotInput{SeasonCode: "DX2627", PlotCode: "R1", HarvestedOn: "2026-12-01", WeightKg: 700, RecordedBySub: "o", RecordedByName: "n"}, "2026-12-01", nil); err != nil {
		t.Fatal(err)
	}
	_ = json.Unmarshal(doJSON(server, "GET", "/dashboards/overview", manager, "").Body.Bytes(), &answer)
	for _, c := range answer.Cards {
		if c.Label == "Kg thu của vụ đang mở" && c.Value != float64(700) {
			t.Errorf("kg card = %+v", c)
		}
	}
	// the office only; every card link is a path inside the app
	mustStatus(t, doJSON(server, "GET", "/dashboards/overview", farmer1, ""), 403)
	for _, c := range answer.Cards {
		if c.Href == "" || c.Href[0] != '/' {
			t.Errorf("href %q", c.Href)
		}
	}
	// an empty cooperative still answers
	empty, _, _ := newTestServer(t)
	mustStatus(t, doJSON(empty, "GET", "/dashboards/overview", manager, ""), 200)
}

// The stages card counts what the worker counts: active plots only.
func TestDashboardStagesCardLeavesStoppedPlotsOut(t *testing.T) {
	server, store, _ := seededDemo(t)
	stages := func() float64 {
		var answer struct {
			Cards []card `json:"cards"`
		}
		_ = json.Unmarshal(doJSON(server, "GET", "/dashboards/overview", manager, "").Body.Bytes(), &answer)
		for _, c := range answer.Cards {
			if c.Label == "Mốc thời vụ trong 7 ngày" {
				return c.Value.(float64)
			}
		}
		return -1
	}
	before := stages()
	if before < 1 {
		t.Fatalf("stages = %v", before)
	}
	_ = store.DeactivatePlot(context.Background(), "MX", "R2")
	if after := stages(); after != before-1 {
		t.Errorf("stages after stopping R2 = %v, was %v", after, before)
	}
}
