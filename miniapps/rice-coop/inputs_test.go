// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/url"
	"testing"
)

func inputForm(plot, day string) url.Values {
	return url.Values{"season_code": {"DX2627"}, "plot_code": {plot}, "applied_on": {day}, "kind": {"FERTILIZER"}, "product": {"NPK 16-16-8"}, "amount": {"25"}, "unit": {"kg"}}
}

func TestAnInputIsRecordedWithItsWriter(t *testing.T) {
	server, store, _ := seeded(t)
	mustStatus(t, do(server, "POST", "/inputs", officer, inputForm("R1", "2026-12-01")), 303)
	list, _ := store.Inputs(context.Background(), "MX", "", 10)
	if len(list) != 1 || list[0].Product != "NPK 16-16-8" || list[0].Amount != 25 || list[0].RecordedBySub != "o1" || list[0].RecordedByName != "Cán Bộ" {
		t.Fatalf("inputs = %+v", list)
	}
	contains(t, do(server, "GET", "/inputs", officer, nil), "NPK 16-16-8", "Cán Bộ")
}

func TestInputWindowAndValues(t *testing.T) {
	server, _, _ := seeded(t)
	mustStatus(t, do(server, "POST", "/inputs", officer, inputForm("R1", "2026-11-24")), 303) // 7 days back
	rec := do(server, "POST", "/inputs", officer, inputForm("R1", "2026-11-23"))              // 8 days back
	mustStatus(t, rec, 400)
	contains(t, rec, "Ngày dùng vật tư phải từ 24/11/2026 đến 01/12/2026.")
	mustStatus(t, do(server, "POST", "/inputs", officer, inputForm("R1", "2026-12-02")), 400)
	for _, mutate := range []func(url.Values){
		func(f url.Values) { f.Set("amount", "0") },
		func(f url.Values) { f.Set("amount", "abc") },
		func(f url.Values) { f.Set("kind", "WATER") },
		func(f url.Values) { f.Set("unit", "t") },
		func(f url.Values) { f.Set("product", "") },
		func(f url.Values) { f.Set("plot_code", "R2") }, // not planted in the season
	} {
		form := inputForm("R1", "2026-12-01")
		mutate(form)
		mustStatus(t, do(server, "POST", "/inputs", officer, form), 400)
	}
}

func TestInputInAClosedSeasonIsRefused(t *testing.T) {
	server, store, _ := seeded(t)
	if err := store.CloseSeason(context.Background(), "MX", "DX2627"); err != nil {
		t.Fatal(err)
	}
	rec := do(server, "POST", "/inputs", officer, inputForm("R1", "2026-12-01"))
	mustStatus(t, rec, 409)
	contains(t, rec, "Vụ DX2627 đã đóng")
	if list, _ := store.Inputs(context.Background(), "MX", "", 10); len(list) != 0 {
		t.Error("an input was stored in a closed season")
	}
}

func TestAFarmerWritesInputsOnlyOnTheirOwnPlot(t *testing.T) {
	server, store, _ := seeded(t)
	ctx := context.Background()
	if err := store.AddPlanting(ctx, "MX", Planting{SeasonCode: "DX2627", PlotCode: "R3", Variety: "ST25", DurationDays: 95, SowedOn: "2026-11-25"}, "2026-12-01", "o1", "n"); err != nil {
		t.Fatal(err)
	}
	mustStatus(t, do(server, "POST", "/inputs", farmer1, inputForm("R3", "2026-12-01")), 403) // the plot of farmer-2
	mustStatus(t, do(server, "POST", "/inputs", farmer1, inputForm("R2", "2026-12-01")), 403) // a plot of nobody
	mustStatus(t, do(server, "POST", "/inputs", farmer1, inputForm("R1", "2026-12-01")), 303)
	mustStatus(t, do(server, "POST", "/inputs", farmer2, inputForm("R3", "2026-12-01")), 303)
	list, _ := store.Inputs(ctx, "MX", "", 10)
	if len(list) != 2 {
		t.Errorf("inputs = %d", len(list))
	}
	// the form of a farmer offers only the plots they may write on
	rec := do(server, "GET", "/inputs", farmer1, nil)
	contains(t, rec, `value="R1"`)
	if body := rec.Body.String(); contains2(body, `value="R3"`) || contains2(body, `value="R2"`) {
		t.Error("a farmer is offered a plot that is not theirs")
	}
}
