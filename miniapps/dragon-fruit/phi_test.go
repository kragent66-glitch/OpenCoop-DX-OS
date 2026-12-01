// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"strings"
	"testing"
)

func days(n int) *int { return &n }

// The case of spec section 5: orchard A sprayed 10 days before the demo, interval VN 7, CN 14, EU 21 days.
func spray(daysBefore int, phi *int, banned ...string) SprayFact {
	return SprayFact{Pesticide: "Anvil 5SC", PerformedOn: day("2026-11-30").AddDate(0, 0, -daysBefore), PHIDays: phi, BannedMarkets: banned}
}

func TestPHIGateFollowsTheMarket(t *testing.T) {
	harvest := day("2026-11-30")
	if block := CheckPHI("VN", harvest, []SprayFact{spray(10, days(7))}); block != nil {
		t.Errorf("VN after 10 days with a 7-day interval: %+v", block)
	}
	block := CheckPHI("EU", harvest, []SprayFact{spray(10, days(21))})
	if block == nil || block.Reason != phiWaiting || block.DaysLeft != 11 || !block.EarliestOn.Equal(day("2026-12-11")) {
		t.Fatalf("EU: %+v", block)
	}
	message := block.gateError("A", "EU").Message
	for _, want := range []string{"Anvil 5SC", "EU", "11/12/2026", "còn 11 ngày", "vườn A"} {
		if !strings.Contains(message, want) {
			t.Errorf("message %q lacks %q", message, want)
		}
	}
	if e := block.gateError("A", "EU"); e.Status != 409 {
		t.Errorf("status = %d", e.Status)
	}
}

func TestPHIGateBoundaryDayPasses(t *testing.T) {
	// Sprayed exactly 21 days before: the 21st day is the first day allowed.
	if block := CheckPHI("EU", day("2026-11-30"), []SprayFact{spray(21, days(21))}); block != nil {
		t.Errorf("the boundary day was refused: %+v", block)
	}
	block := CheckPHI("EU", day("2026-11-30"), []SprayFact{spray(20, days(21))})
	if block == nil || block.DaysLeft != 1 {
		t.Errorf("one day short: %+v", block)
	}
	// An interval of 0 days allows the spray day itself.
	if block := CheckPHI("VN", day("2026-11-30"), []SprayFact{spray(0, days(0))}); block != nil {
		t.Errorf("a 0-day interval: %+v", block)
	}
}

func TestPHIGateFailsClosedOnMissingData(t *testing.T) {
	block := CheckPHI("CN", day("2026-11-30"), []SprayFact{spray(100, nil)})
	if block == nil || block.Reason != phiMissing {
		t.Fatalf("no interval for CN: %+v", block)
	}
	if !strings.Contains(block.gateError("A", "CN").Message, "chưa khai thời gian cách ly") {
		t.Error("the message does not say the interval is missing")
	}
}

func TestPHIGateBannedForTheMarketOnly(t *testing.T) {
	sprays := []SprayFact{spray(200, days(7), "EU")}
	if block := CheckPHI("EU", day("2026-11-30"), sprays); block == nil || block.Reason != phiBanned {
		t.Errorf("banned for EU: %+v", block)
	}
	if block := CheckPHI("VN", day("2026-11-30"), sprays); block != nil {
		t.Errorf("the ban of EU refused VN: %+v", block)
	}
	// A ban older than the 365-day window no longer counts.
	if block := CheckPHI("EU", day("2026-11-30"), []SprayFact{spray(366, days(7), "EU")}); block != nil {
		t.Errorf("a spray outside the window: %+v", block)
	}
}

func TestPHIGateWithoutSpraysPasses(t *testing.T) {
	if block := CheckPHI("EU", day("2026-11-30"), nil); block != nil {
		t.Errorf("no spray: %+v", block)
	}
	// A spray after the harvest date says nothing about that harvest.
	if block := CheckPHI("EU", day("2026-11-30"), []SprayFact{spray(-2, nil)}); block != nil {
		t.Errorf("a later spray: %+v", block)
	}
}

func TestPHIGateNamesTheReasonThatHoldsLongest(t *testing.T) {
	sprays := []SprayFact{spray(10, days(21)), spray(3, days(21)), {Pesticide: "Khác", PerformedOn: day("2026-11-01"), PHIDays: nil}}
	if block := CheckPHI("EU", day("2026-11-30"), sprays); block == nil || block.Reason != phiMissing {
		t.Errorf("missing data comes before a wait: %+v", block)
	}
	block := CheckPHI("EU", day("2026-11-30"), sprays[:2])
	if block == nil || block.DaysLeft != 18 {
		t.Errorf("the latest wait: %+v", block)
	}
	if block := CheckPHI("EU", day("2026-11-30"), append(sprays, spray(30, days(1), "EU"))); block == nil || block.Reason != phiBanned {
		t.Errorf("a ban comes first: %+v", block)
	}
}
