// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import "fmt"

// The demo of the cooperative LN (spec 4.6). The days are counted back from the day of the run, so there is always one block
// in its period (B2) and one that clears tomorrow (B4). seed-demo writes straight through the store, so it is not held to the
// date windows of the forms (the sprays of 20 and 10 days ago are outside the 7 day window).

// demoFarmerSub is the fixed id of the demo account farmer_ln, the account of household 1.
const demoFarmerSub = "6f2c9a10-1b3d-4e5f-8a01-0000000000c1"

type seedSpray struct {
	Block, Product string
	Back           int // days before the run
}

type seedLot struct {
	Block string
	Back  int
	Kg    int
}

type seedPlan struct {
	Products []Product
	Blocks   []Block
	Sprays   []seedSpray
	Lots     []seedLot
}

func demoPlan() seedPlan {
	return seedPlan{
		Products: []Product{{Name: "Abamectin", ActiveIngredient: "Abamectin", PhiDays: 7}, {Name: "Azoxystrobin", ActiveIngredient: "Azoxystrobin", PhiDays: 14}},
		Blocks: []Block{
			{Code: "B1", Name: "Vườn đồi 1", HouseholdID: "hh_ln_1", HouseholdUserID: demoFarmerSub, AreaM2: 6000, TreeCount: 60, PUC: "VN-BG-0001", GlobalGAP: "GGN-4056-0001"},
			{Code: "B2", Name: "Vườn đồi 2", HouseholdID: "hh_ln_1", HouseholdUserID: demoFarmerSub, AreaM2: 4500, TreeCount: 45, PUC: "VN-BG-0002", GlobalGAP: "GGN-4056-0002"},
			{Code: "B3", Name: "Vườn suối", HouseholdID: "hh_ln_2", AreaM2: 8000, TreeCount: 80, PUC: "VN-BG-0003", GlobalGAP: "GGN-4056-0003"},
			{Code: "B4", Name: "Vườn cổng", HouseholdID: "hh_ln_3", AreaM2: 3000, TreeCount: 30, PUC: "VN-BG-0004", GlobalGAP: "GGN-4056-0004"},
		},
		Sprays: []seedSpray{{"B1", "Azoxystrobin", 20}, {"B2", "Azoxystrobin", 3}, {"B3", "Abamectin", 10}, {"B4", "Abamectin", 6}},
		Lots:   []seedLot{{"B1", 1, 800}, {"B3", 2, 1200}},
	}
}

// SeedCounts is what seed-demo added.
type SeedCounts struct{ Blocks, Sprays, Lots, Batches int }

// Line is the one line seed-demo prints.
func (c SeedCounts) Line(htx string) string {
	if c == (SeedCounts{}) {
		return fmt.Sprintf("seed-demo %s: nothing added", htx)
	}
	return fmt.Sprintf("seed-demo %s: blocks=%d sprays=%d lots=%d batches=%d", htx, c.Blocks, c.Sprays, c.Lots, c.Batches)
}

// seedSprays and seedLots work the plan out for a run day: the spray lines (without ids) and the lots that pass the gate.
func (p seedPlan) sprays(today string) []Spray {
	phi := map[string]int{}
	for _, product := range p.Products {
		phi[product.Name] = product.PhiDays
	}
	var out []Spray
	for _, s := range p.Sprays {
		on := addDays(today, -s.Back)
		out = append(out, Spray{BlockCode: s.Block, SprayedOn: on, ProductName: s.Product, DoseAmount: 10, DoseUnit: "ML_PER_16L", Tanks: 4,
			PhiDays: phi[s.Product], PhiUntil: addDays(on, phi[s.Product]), RecordedBySub: "seed-demo", RecordedByName: "Dữ liệu mẫu"})
	}
	return out
}

func (p seedPlan) lots(today string) []HarvestLot {
	sprays := p.sprays(today)
	var out []HarvestLot
	for _, l := range p.Lots {
		day := addDays(today, -l.Back)
		var block Block
		for _, b := range p.Blocks {
			if b.Code == l.Block {
				block = b
			}
		}
		var ofBlock []Spray
		for _, s := range sprays {
			if s.BlockCode == l.Block {
				ofBlock = append(ofBlock, s)
			}
		}
		_, until, _ := phiClearOn(ofBlock, day)
		out = append(out, HarvestLot{Code: lotCode(l.Block, day, 1), BlockCode: l.Block, HarvestedOn: day, QuantityKg: l.Kg, PUC: block.PUC, GlobalGAP: block.GlobalGAP,
			PhiClearFrom: until, Source: "form", RecordedBySub: "seed-demo", RecordedByName: "Dữ liệu mẫu"})
	}
	return out
}
