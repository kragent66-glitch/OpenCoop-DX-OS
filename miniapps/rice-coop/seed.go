// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import "fmt"

// The demo of the cooperative MX (spec 4.6). The days are counted back from the day of the run, so there is always one stage
// due tomorrow (R2 tillering) and no reading for today (so the browser story can record one). seed-demo writes straight
// through the store, so it is not held to the date windows of the forms (the readings of ten days ago are outside the 3 day window).

// demoHtx is the only cooperative the demo data fits: its households are hh_mx_1..3 and its farmer account is farmer_mx.
const demoHtx = "MX"

// demoFarmerSub is the fixed id of the demo account farmer_mx, the account of household 1.
const demoFarmerSub = "6f2c9a10-1b3d-4e5f-8a01-0000000000d1"

// seedReading is one AWD reading of the plan.
type seedReading struct {
	PlotCode, MeasuredOn string
	LevelCm              int
}

type seedPlan struct {
	Plots     []Plot
	Seasons   []Season // HT26 is closed after its rows are written
	Plantings []Planting
	DoneAll   []Planting // the plantings whose six stages are all done (the closed season's)
	Readings  []seedReading
	Inputs    []InputInput
	Lots      []RiceLot
}

// seedLevels are the readings of each AWD plot from ten days ago to yesterday.
var seedLevels = []int{5, 3, 0, -4, -8, -12, -15, 5, 3, 0}

func demoPlan(today string) seedPlan {
	back := func(n int) string { return addDays(today, -n) }
	closedPlanting := Planting{SeasonCode: "HT26", PlotCode: "R1", Variety: "ST25", DurationDays: 95, SowedOn: back(195)}
	plan := seedPlan{
		Plots: []Plot{
			{Code: "R1", Name: "Ruộng đầu làng", HouseholdID: "hh_mx_1", HouseholdUserID: demoFarmerSub, AreaM2: 10000, AWDEnrolled: true, Rotation: "RICE_ONLY"},
			{Code: "R2", Name: "Ruộng sau kênh", HouseholdID: "hh_mx_2", AreaM2: 7000, AWDEnrolled: true, Rotation: "RICE_ONLY"},
			{Code: "R3", Name: "Ruộng lúa–tôm 1", HouseholdID: "hh_mx_3", AreaM2: 12000, Rotation: "RICE_SHRIMP", ShrimpPondCode: "A1"},
			{Code: "R4", Name: "Ruộng lúa–tôm 2", HouseholdID: "hh_mx_3", AreaM2: 9000, Rotation: "RICE_SHRIMP", ShrimpPondCode: "A2"},
		},
		Seasons: []Season{
			{Code: "HT26", Name: "Hè Thu 2026", SowFrom: back(215), SowTo: back(180)},
			{Code: "DX2627", Name: "Đông Xuân 2026–2027", SowFrom: back(30), SowTo: addDays(today, 30)},
		},
		Plantings: []Planting{
			closedPlanting,
			{SeasonCode: "DX2627", PlotCode: "R1", Variety: "ST25", DurationDays: 95, SowedOn: back(12)},
			{SeasonCode: "DX2627", PlotCode: "R2", Variety: "ST25", DurationDays: 95, SowedOn: back(19)}, // tillering tomorrow
			{SeasonCode: "DX2627", PlotCode: "R3", Variety: "ST25", DurationDays: 95, SowedOn: back(5), ShrimpSeasonCode: "DX-2026"},
		},
		DoneAll: []Planting{closedPlanting},
		Inputs: []InputInput{
			{SeasonCode: "DX2627", PlotCode: "R1", AppliedOn: back(12), Kind: "SEED", Product: "Lúa giống ST25", Unit: "kg", Amount: 150},
			{SeasonCode: "DX2627", PlotCode: "R1", AppliedOn: back(7), Kind: "FERTILIZER", Product: "NPK 16-16-8", Unit: "kg", Amount: 120},
			{SeasonCode: "DX2627", PlotCode: "R2", AppliedOn: back(19), Kind: "SEED", Product: "Lúa giống ST25", Unit: "kg", Amount: 100},
			{SeasonCode: "DX2627", PlotCode: "R2", AppliedOn: back(10), Kind: "FERTILIZER", Product: "Urê", Unit: "kg", Amount: 60},
		},
		Lots: []RiceLot{{Code: lotCode("R1", back(100), 1), SeasonCode: "HT26", PlotCode: "R1", HarvestedOn: back(100), WeightKg: 5400}},
	}
	for _, plot := range []string{"R1", "R2"} {
		for i, level := range seedLevels {
			plan.Readings = append(plan.Readings, seedReading{PlotCode: plot, MeasuredOn: back(10 - i), LevelCm: level})
		}
	}
	for i := range plan.Inputs {
		plan.Inputs[i].RecordedBySub, plan.Inputs[i].RecordedByName = "seed-demo", "Dữ liệu mẫu"
	}
	for i := range plan.Lots {
		plan.Lots[i].RecordedBySub, plan.Lots[i].RecordedByName = "seed-demo", "Dữ liệu mẫu"
	}
	return plan
}

// SeedCounts is what seed-demo added.
type SeedCounts struct{ Plots, Plantings, Readings, Lots int }

// Line is the one line seed-demo prints.
func (c SeedCounts) Line(htx string) string {
	if c == (SeedCounts{}) {
		return fmt.Sprintf("seed-demo %s: nothing added", htx)
	}
	return fmt.Sprintf("seed-demo %s: plots=%d plantings=%d readings=%d lots=%d", htx, c.Plots, c.Plantings, c.Readings, c.Lots)
}

// checkSeedHtx: the demo data holds the households and the account of MX; any other code would get them too.
func checkSeedHtx(htx string) error {
	if htx != demoHtx {
		return fmt.Errorf("seed-demo supports only the demo cooperative %s, not %q", demoHtx, htx)
	}
	return nil
}
