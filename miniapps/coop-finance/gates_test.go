// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"errors"
	"testing"
)

// A pool of 1.000.000.000 đ with 5 % caps: one household may owe at most 50.000.000 đ.
var pool5 = Pool{EquityVND: 1_000_000_000, MaxMemberBP: 500, MaxOverdueBP: 500}

func contract(id, household string, limit, confirmed, pending, repaid int64, due int) Contract {
	return Contract{ID: id, HouseholdID: household, HouseholdName: "Hộ " + household, LimitVND: limit, DueOn: day(2026, 12, due),
		ConfirmedVND: confirmed, PendingVND: pending, RepaidVND: repaid}
}

func gateRefused(err error) bool {
	var g *GateError
	return errors.As(err, &g)
}

func TestMemberCapIsExactlyFivePercentOfTheEquity(t *testing.T) {
	if MemberCap(pool5) != 50_000_000 {
		t.Fatalf("cap = %d", MemberCap(pool5))
	}
	if MemberCap(Pool{EquityVND: 1_000_000_007, MaxMemberBP: 500}) != 50_000_000 { // rounded down, never up
		t.Error("the cap is rounded up")
	}
}

func TestGateOneLetsTheHouseholdReachTheCapAndNotOneDongMore(t *testing.T) {
	today := day(2026, 11, 30)
	// Household H owes 30 M on one contract and waits for 10 M on another: 40 M committed.
	contracts := []Contract{contract("c1", "H", 100_000_000, 30_000_000, 0, 0, 31), contract("c2", "H", 100_000_000, 0, 10_000_000, 0, 31)}
	if err := checkNewDelivery(pool5, contracts, "c1", 10_000_000, today); err != nil {
		t.Errorf("exactly the cap was refused: %v", err)
	}
	if err := checkNewDelivery(pool5, contracts, "c1", 10_000_001, today); !gateRefused(err) {
		t.Errorf("one dong over the cap passed: %v", err)
	}
	// A repayment frees room under the cap.
	contracts[0].RepaidVND = 5_000_000
	if err := checkNewDelivery(pool5, contracts, "c1", 15_000_000, today); err != nil {
		t.Errorf("room freed by a repayment was not used: %v", err)
	}
}

func TestContractLimitAndDueDay(t *testing.T) {
	today := day(2026, 11, 30)
	contracts := []Contract{contract("c1", "H", 20_000_000, 15_000_000, 4_000_000, 0, 31)}
	if err := checkNewDelivery(pool5, contracts, "c1", 1_000_000, today); err != nil {
		t.Errorf("up to the limit was refused: %v", err)
	}
	if err := checkNewDelivery(pool5, contracts, "c1", 1_000_001, today); !gateRefused(err) {
		t.Error("over the contract limit passed")
	}
	past := []Contract{contract("c1", "H", 20_000_000, 0, 0, 0, 1)}
	past[0].DueOn = day(2026, 11, 29) // the day before today
	if err := checkNewDelivery(pool5, past, "c1", 1, today); !gateRefused(err) {
		t.Error("a contract past due took a new delivery")
	}
	if err := checkNewDelivery(pool5, contracts, "nope", 1, today); !gateRefused(err) {
		t.Error("an unknown contract passed")
	}
}

func TestGateTwoBlocksEveryoneWhenOverdueIsMoreThanFivePercent(t *testing.T) {
	today := day(2026, 12, 10)
	// 95 M owed on time (due 31 Dec) and 5 M overdue (due 1 Dec): exactly 5 %, not blocked.
	contracts := []Contract{contract("ok", "A", 100_000_000, 95_000_000, 0, 0, 31), contract("late", "B", 50_000_000, 5_000_000, 0, 0, 1),
		contract("new", "C", 50_000_000, 0, 0, 0, 31)}
	if e := exposure(contracts, today); e.Outstanding != 100_000_000 || e.Overdue != 5_000_000 || OverdueBlocked(pool5, e) {
		t.Fatalf("exposure = %+v, blocked = %v", e, OverdueBlocked(pool5, e))
	}
	if err := checkNewDelivery(pool5, contracts, "new", 1_000_000, today); err != nil {
		t.Errorf("exactly 5 %% overdue blocked a household with no debt: %v", err)
	}
	// One more dong overdue and every new disbursement stops, also for a household that owes nothing.
	contracts[1].ConfirmedVND = 5_000_001
	if err := checkNewDelivery(pool5, contracts, "new", 1_000_000, today); !gateRefused(err) {
		t.Error("over 5 % overdue did not block")
	}
	if err := checkConfirm(pool5, contracts, Delivery{ContractID: "new"}, today); !gateRefused(err) {
		t.Error("the confirmation (the disbursement) was not blocked")
	}
	// Collecting the overdue lifts the block.
	contracts[1].RepaidVND = 5_000_001
	if err := checkNewDelivery(pool5, contracts, "new", 1_000_000, today); err != nil {
		t.Errorf("the block stayed after the overdue was repaid: %v", err)
	}
}

func TestGateThreePendingIsNeverDebt(t *testing.T) {
	today := day(2026, 12, 10)
	// 50 M waiting for confirmation on a contract that is past due: it is not overdue debt.
	contracts := []Contract{contract("late", "A", 50_000_000, 0, 50_000_000, 0, 1), contract("ok", "B", 50_000_000, 10_000_000, 0, 0, 31)}
	if e := exposure(contracts, today); e.Overdue != 0 || e.Outstanding != 10_000_000 {
		t.Errorf("pending counted as debt: %+v", e)
	}
}

func TestRepaymentIsAtMostWhatIsOwed(t *testing.T) {
	contracts := []Contract{contract("c1", "H", 50_000_000, 10_000_000, 5_000_000, 4_000_000, 31)}
	if err := checkRepayment(contracts, "c1", 6_000_000); err != nil {
		t.Errorf("repaying all was refused: %v", err)
	}
	if err := checkRepayment(contracts, "c1", 6_000_001); !gateRefused(err) {
		t.Error("repaying more than owed (counting what is only pending) passed")
	}
}

func TestMoneyAndPercentText(t *testing.T) {
	for in, want := range map[string]int64{"185000": 185000, "185.000": 185000, "1 250 000": 1250000} {
		if got, ok := parseMoney(in); !ok || got != want {
			t.Errorf("parseMoney(%q) = %d, %v", in, got, ok)
		}
	}
	for _, bad := range []string{"0", "-5", "1,5", "abc", "10000000000000000000"} {
		if _, ok := parseMoney(bad); ok {
			t.Errorf("parseMoney(%q) passed", bad)
		}
	}
	for in, want := range map[string]int{"5": 500, "4,5": 450, "12.25": 1225, "0": 0} {
		if got, ok := parseBP(in); !ok || got != want {
			t.Errorf("parseBP(%q) = %d, %v", in, got, ok)
		}
	}
	if bpText(500) != "5 %" || bpText(450) != "4,5 %" || bpText(1225) != "12,25 %" || moneyText(50_000_000) != "50.000.000 đ" {
		t.Error("text")
	}
}
