// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import "testing"

func sum(lines []Line) int64 {
	var total int64
	for _, l := range lines {
		total += l.AmountVND
	}
	return total
}

func TestSettlementNetCanBeAShortfall(t *testing.T) {
	if SettlementNet(100_000_000, 40_000_000, 2_000_000, 3_000_000) != 55_000_000 {
		t.Error("net")
	}
	if SettlementNet(10_000_000, 40_000_000, 2_000_000, 0) != -32_000_000 {
		t.Error("a lost season is a negative net, not zero")
	}
}

func TestDistributableKeepsTheFundAndNeverSharesALoss(t *testing.T) {
	if Distributable(100_000_000, 2000) != 80_000_000 {
		t.Error("20 % fund")
	}
	if Distributable(100_000_001, 2000) != 80_000_000 { // rounded down: the dong left stays in the fund
		t.Error("rounding")
	}
	if Distributable(-5_000_000, 0) != 0 || Distributable(0, 0) != 0 {
		t.Error("a loss was distributed")
	}
	if Distributable(9_000_000_000_000_000, 1) != 8_999_100_000_000_000 { // no overflow near the int64 limit
		t.Errorf("big = %d", Distributable(9_000_000_000_000_000, 1))
	}
}

func TestDistributeAddsUpToTheDongAndFollowsUsage(t *testing.T) {
	usage := []Usage{{HouseholdID: "a", UsageVND: 1}, {HouseholdID: "b", UsageVND: 1}, {HouseholdID: "c", UsageVND: 1}}
	lines := Distribute(100, usage) // 33,33 each: one of them gets the 100th dong
	if sum(lines) != 100 || lines[0].AmountVND+lines[1].AmountVND+lines[2].AmountVND != 100 {
		t.Fatalf("lines = %+v", lines)
	}
	if lines[0].AmountVND != 34 || lines[1].AmountVND != 33 || lines[2].AmountVND != 33 { // ties go by household id
		t.Errorf("tie break = %+v", lines)
	}
	usage = []Usage{{HouseholdID: "a", UsageVND: 300_000_000}, {HouseholdID: "b", UsageVND: 100_000_000}, {HouseholdID: "z", UsageVND: 0}}
	lines = Distribute(80_000_000, usage)
	if len(lines) != 2 || lines[0].AmountVND != 60_000_000 || lines[1].AmountVND != 20_000_000 {
		t.Errorf("3:1 = %+v", lines)
	}
	// Awkward numbers still add up exactly.
	usage = []Usage{{HouseholdID: "a", UsageVND: 7}, {HouseholdID: "b", UsageVND: 11}, {HouseholdID: "c", UsageVND: 13}, {HouseholdID: "d", UsageVND: 17}}
	for _, amount := range []int64{1, 2, 3, 47, 999_999_999, 123_456_789_012} {
		if got := sum(Distribute(amount, usage)); got != amount {
			t.Errorf("Distribute(%d) adds up to %d", amount, got)
		}
	}
	if Distribute(0, usage) != nil || Distribute(100, nil) != nil {
		t.Error("nothing to share gives no line")
	}
	// Big amounts times big usage pass int64: big integers keep it exact.
	usage = []Usage{{HouseholdID: "a", UsageVND: 900_000_000_000_000}, {HouseholdID: "b", UsageVND: 100_000_000_000_000}}
	if lines := Distribute(500_000_000_000_000, usage); lines[0].AmountVND != 450_000_000_000_000 || sum(lines) != 500_000_000_000_000 {
		t.Errorf("big = %+v", lines)
	}
}
