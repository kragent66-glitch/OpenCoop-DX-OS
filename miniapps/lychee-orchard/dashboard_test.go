// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/json"
	"testing"
)

func TestDashboardCardsFromSeededData(t *testing.T) {
	server, store, _ := newTestServer(t)
	if _, err := store.Seed(context.Background(), "LN", "2026-12-01"); err != nil {
		t.Fatal(err)
	}
	for _, token := range []string{officer, manager} {
		rec := do(server, "GET", "/dashboards/overview", token, nil)
		mustStatus(t, rec, 200)
		var body struct {
			Cards []struct {
				Label  string `json:"label_vi"`
				Value  any    `json:"value"`
				Status string `json:"status"`
				Href   string `json:"href"`
			} `json:"cards"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || len(body.Cards) != 4 {
			t.Fatalf("body = %s, %v", rec.Body.String(), err)
		}
		want := []float64{4, 2, 2000, 1}
		for i, c := range body.Cards {
			if c.Value != want[i] || c.Label == "" || c.Href == "" {
				t.Errorf("card %d = %+v, want value %v", i, c, want[i])
			}
		}
		if body.Cards[1].Status != "warn" {
			t.Errorf("blocks in PHI card status = %q", body.Cards[1].Status)
		}
	}
	mustStatus(t, do(server, "GET", "/dashboards/overview", farmer1, nil), 403)
	mustStatus(t, do(server, "GET", "/dashboards/overview", "", nil), 401)
}

func TestDashboardOfAnEmptyCooperativeIsZeros(t *testing.T) {
	server, _, _ := newTestServer(t)
	rec := do(server, "GET", "/dashboards/overview", manager, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, `"value":0`)
}

func TestOverviewCountsAMonthOfHarvestAndIgnoresVoidSprays(t *testing.T) {
	ctx, store := context.Background(), newFakeStore()
	_, _ = store.Seed(ctx, "LN", "2026-12-01")
	// a spray that is voided stops counting for "in PHI today"
	sprays, _ := store.Sprays(ctx, "LN", "B2", 5)
	if _, err := store.VoidSpray(ctx, "LN", sprays[0].ID, "nhầm", "m1", nil); err != nil {
		t.Fatal(err)
	}
	o, err := store.Overview(ctx, "LN", "2026-12-01")
	if err != nil || o.ActiveBlocks != 4 || o.BlocksInPhi != 1 || o.Kg30Days != 2000 || o.OpenBatches != 1 {
		t.Errorf("overview = %+v, %v", o, err)
	}
	// 31 days later the lots are out of the 30 day window
	if o, _ = store.Overview(ctx, "LN", "2027-01-05"); o.Kg30Days != 0 {
		t.Errorf("overview = %+v", o)
	}
}
