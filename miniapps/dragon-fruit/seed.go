// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"fmt"
	"time"
)

// The demo data of spec section 5 (cooperative BT, HTX Thanh Long Hàm Thuận Nam), made by `dragon-fruit seed-demo BT`:
//   - orchards A (1,200 white-flesh pillars) and B (800 red-flesh) on growing-area code BT-HTN-001 (CN, EU), C (1,000
//     white-flesh) and D (600 red-flesh) on BT-HTN-002 (VN only);
//   - orchard A has two cycles open at once, natural and lighting, and a lighting log paid in advance by the cooperative;
//   - orchard A was sprayed with a brown-spot fungicide 10 days before the run (interval VN 7, CN 14, EU 21 days), so a
//     ticket for VN passes and one for EU is refused with 11 days left; orchard C's fruit cannot ship to CN;
//   - the usual markets and grades, today's prices, a packing facility for CN and EU, and cold room KL-01 registered in
//     the core (its readings are the MQTT step of platform/demo/seed-dragon-fruit.sh).
// A second run changes nothing once the cooperative has data.

type demoOrchard struct {
	Code, Name, Variety, PUC string
	Pillars, AreaM2          int
}

var demoOrchards = []demoOrchard{
	{Code: "A", Name: "Vườn A", Variety: "white", PUC: "BT-HTN-001", Pillars: 1200, AreaM2: 6000},
	{Code: "B", Name: "Vườn B", Variety: "red", PUC: "BT-HTN-001", Pillars: 800, AreaM2: 4000},
	{Code: "C", Name: "Vườn C", Variety: "white", PUC: "BT-HTN-002", Pillars: 1000, AreaM2: 5000},
	{Code: "D", Name: "Vườn D", Variety: "red", PUC: "BT-HTN-002", Pillars: 600, AreaM2: 3000},
}

const (
	demoPesticide   = "Anvil 5SC"
	demoSprayDays   = 10
	demoColdRoom    = "KL-01"
	demoFacility    = "BT-PHC-01"
	demoRecordedBy  = "seed-demo"
	demoRecordedFor = "Dữ liệu mẫu"
)

// demoPrices are today's prices per kilogram by market and grade.
var demoPrices = map[string]map[string]int64{
	"VN": {"G1": 22000, "G2": 16000, "G3": 10000},
	"CN": {"G1": 31000, "G2": 24000, "G3": 15000},
	"EU": {"G1": 45000, "G2": 36000},
}

// seedDemo fills the plugin's tables for htx and registers the cold room in the core (app mode). It prints one line.
func seedDemo(ctx context.Context, store Store, core Core, htx string, now time.Time) (string, error) {
	if !htxPattern.MatchString(htx) {
		return "", errors.New("the cooperative code is 1 to 20 characters: capital letters, digits, - or _")
	}
	if err := core.RegisterColdRoom(ctx, Caller{Htx: htx}, demoColdRoom, "Kho lạnh 1"); err != nil {
		return "", fmt.Errorf("register cold room: %w", err)
	}
	if err := store.SaveColdRoom(ctx, htx, ColdRoom{Code: demoColdRoom, Name: "Kho lạnh 1", MinTempC: defaultMinTempC, MaxTempC: defaultMaxTempC}); err != nil {
		return "", err
	}
	has, err := store.HasData(ctx, htx)
	if err != nil {
		return "", err
	}
	if has {
		return fmt.Sprintf("seed-demo %s: cold room %s registered, orchards already there, nothing added", htx, demoColdRoom), nil
	}
	today := vietnamDay(now)
	step := func(what string, err error) error {
		if err != nil {
			return fmt.Errorf("%s: %w", what, err)
		}
		return nil
	}
	for _, m := range defaultMarkets {
		if err := step("market "+m.Code, store.SaveMarket(ctx, htx, m)); err != nil {
			return "", err
		}
	}
	for _, g := range defaultGrades {
		if err := step("grade "+g.Code, store.SaveGrade(ctx, htx, g)); err != nil {
			return "", err
		}
	}
	for market, grades := range demoPrices {
		for grade, price := range grades {
			if err := step("price", store.SavePrice(ctx, htx, Price{Date: today, Market: market, Grade: grade, PriceVND: price})); err != nil {
				return "", err
			}
		}
	}
	validTo := time.Date(today.Year()+1, 12, 31, 0, 0, 0, 0, time.UTC)
	from := time.Date(today.Year(), 1, 1, 0, 0, 0, 0, time.UTC)
	if err := step("growing areas", errors.Join(
		store.SaveGrowingArea(ctx, htx, GrowingArea{Code: "BT-HTN-001", AllowedMarkets: []string{"CN", "EU"}, ValidFrom: from, ValidTo: validTo}),
		store.SaveGrowingArea(ctx, htx, GrowingArea{Code: "BT-HTN-002", AllowedMarkets: []string{"VN"}, ValidFrom: from, ValidTo: validTo}),
		store.SaveFacility(ctx, htx, Facility{Code: demoFacility, Name: "Nhà đóng gói Hàm Thuận Nam", AllowedMarkets: []string{"CN", "EU"}, ValidTo: validTo}),
	)); err != nil {
		return "", err
	}
	orchards := map[string]Orchard{}
	for _, d := range demoOrchards {
		area, _, err := store.GetGrowingArea(ctx, htx, d.PUC)
		if err != nil {
			return "", err
		}
		o := Orchard{Code: d.Code, Name: d.Name, PillarCount: d.Pillars, AreaM2: d.AreaM2, Variety: d.Variety, PlantedYear: today.Year() - 5, PUCID: area.ID}
		if err := step("orchard "+d.Code, store.SaveOrchard(ctx, htx, o)); err != nil {
			return "", err
		}
		if orchards[d.Code], _, err = store.GetOrchard(ctx, htx, d.Code); err != nil {
			return "", err
		}
	}
	a := orchards["A"]
	for _, c := range []Cycle{
		{OrchardID: a.ID, CycleCode: "DOT1", Kind: "NATURAL", BloomOn: today.AddDate(0, 0, -30), ExpectedHarvestOn: today.AddDate(0, 0, 5), EstimatedKg: 6000, Status: "OPEN"},
		{OrchardID: a.ID, CycleCode: "DOT2", Kind: "LIGHTING", BloomOn: today.AddDate(0, 0, -12), ExpectedHarvestOn: today.AddDate(0, 0, 23), EstimatedKg: 4000, Status: "OPEN"},
		{OrchardID: orchards["B"].ID, CycleCode: "DOT1", Kind: "NATURAL", BloomOn: today.AddDate(0, 0, -32), ExpectedHarvestOn: today.AddDate(0, 0, 3), EstimatedKg: 3500, Status: "OPEN"},
		{OrchardID: orchards["C"].ID, CycleCode: "DOT1", Kind: "NATURAL", BloomOn: today.AddDate(0, 0, -35), ExpectedHarvestOn: today, EstimatedKg: 4500, Status: "HARVESTING"},
	} {
		if err := step("cycle", store.AddCycle(ctx, htx, c)); err != nil {
			return "", err
		}
	}
	cycles, err := store.ListCycles(ctx, htx, a.ID)
	if err != nil {
		return "", err
	}
	for _, c := range cycles {
		if c.Kind == "LIGHTING" {
			err := store.AddLighting(ctx, htx, LightingLog{OrchardID: a.ID, CycleID: c.ID, StartedOn: today.AddDate(0, 0, -3), Nights: 3,
				PillarsLit: 400, KWh: 360, CostVND: 1080000, AdvancedByHTX: true, RecordedBySub: demoRecordedBy})
			if err := step("lighting", err); err != nil {
				return "", err
			}
		}
	}
	if err := step("pesticide", store.SavePesticide(ctx, htx, Pesticide{Name: demoPesticide, ActiveIngredient: "Hexaconazole", Unit: "ml", Active: true})); err != nil {
		return "", err
	}
	pesticides, err := store.ListPesticides(ctx, htx)
	if err != nil || len(pesticides) == 0 {
		return "", fmt.Errorf("read pesticide: %w", err)
	}
	p := pesticides[0]
	for market, days := range map[string]int{"VN": 7, "CN": 14, "EU": 21} {
		if err := step("interval", store.SetPHI(ctx, htx, p.ID, market, days)); err != nil {
			return "", err
		}
	}
	err = store.AddLog(ctx, htx, CultivationLog{OrchardID: a.ID, Activity: "SPRAY", PesticideID: p.ID, PerformedOn: today.AddDate(0, 0, -demoSprayDays),
		Dose: "20 ml/bình 16 lít, trị đốm nâu", RecordedBySub: demoRecordedBy, RecordedByName: demoRecordedFor})
	if err := step("spray", err); err != nil {
		return "", err
	}
	if err := step("fertilize", store.AddLog(ctx, htx, CultivationLog{OrchardID: orchards["C"].ID, Activity: "FERTILIZE", PerformedOn: today.AddDate(0, 0, -20),
		Dose: "NPK 16-16-8, 0,5 kg/trụ", RecordedBySub: demoRecordedBy, RecordedByName: demoRecordedFor})); err != nil {
		return "", err
	}
	return fmt.Sprintf("seed-demo %s: orchards=%d cycles=4 markets=%d cold_room=%s, orchard A sprayed %d days ago", htx, len(demoOrchards),
		len(defaultMarkets), demoColdRoom, demoSprayDays), nil
}
