// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"testing"
	"time"
)

func at(y int, m time.Month, d int) time.Time { return time.Date(y, m, d, 3, 0, 0, 0, time.UTC) } // 10:00 in Vietnam

// Spec section 14: simple daily interest, rounded down at every part, from the confirmation day to the payment day or as_of;
// a repayment pays the oldest delivery first.
func TestInterestWorkedExampleWithRepaymentBetweenDeliveries(t *testing.T) {
	book := loanBook{
		InterestBP: 1200,
		Deliveries: []bookDelivery{{ConfirmedAt: at(2026, 1, 1), AmountVND: 10_000_000}, {ConfirmedAt: at(2026, 2, 1), AmountVND: 5_000_000}},
		Repayments: []bookRepayment{{PaidOn: day(2026, 3, 1), PrincipalVND: 12_000_000}},
	}
	// 10 M for 59 days = 193.972, 2 M for 28 days = 18.410, 3 M left for 59 days to 1 April = 58.191.
	got := computeBalance(book, day(2026, 4, 1))
	if got.PrincipalVND != 3_000_000 || got.InterestVND != 270_573 {
		t.Fatalf("balance = %+v", got)
	}
	// Before the repayment the same book owes both deliveries and their interest so far.
	early := computeBalance(book, day(2026, 2, 15))
	if early.PrincipalVND != 15_000_000 || early.InterestVND != 10_000_000*1200*45/3_650_000+5_000_000*1200*14/3_650_000 {
		t.Fatalf("early = %+v", early)
	}
	if none := computeBalance(book, day(2025, 12, 31)); none != (Balance{}) {
		t.Fatalf("before any delivery = %+v", none)
	}
}

func TestInterestPaidByOffsetAndAdvancesWithoutInterest(t *testing.T) {
	book := loanBook{
		InterestBP:        1200,
		Deliveries:        []bookDelivery{{ConfirmedAt: at(2026, 1, 1), AmountVND: 10_000_000}},
		Advances:          []datedAmount{{On: day(2026, 1, 10), AmountVND: 400_000}},
		Repayments:        []bookRepayment{{PaidOn: day(2026, 3, 1), PrincipalVND: 4_000_000, InterestVND: 100_000}},
		AdvanceRepayments: []datedAmount{{On: day(2026, 3, 1), AmountVND: 150_000}},
	}
	got := computeBalance(book, day(2026, 4, 1))
	// 4 M for 59 days (64.65 -> 64.652) and 6 M for 90 days (177.534), less the 100.000 paid.
	want := int64(4_000_000*1200*59/3_650_000 + 6_000_000*1200*90/3_650_000 - 100_000)
	if got.PrincipalVND != 6_000_000 || got.InterestVND != want || got.AdvancesVND != 250_000 {
		t.Fatalf("balance = %+v, want interest %d", got, want)
	}
}

func TestOffsetIsTakenInterestThenPrincipalThenAdvancesAndNeverMoreThanOwed(t *testing.T) {
	owed := Balance{InterestVND: 270_573, PrincipalVND: 3_000_000, AdvancesVND: 400_000}
	got := clampOffset(owed, Offset{InterestVND: 270_573, PrincipalVND: 3_000_000, AdvancesVND: 400_000})
	if got != (Offset{InterestVND: 270_573, PrincipalVND: 3_000_000, AdvancesVND: 400_000}) {
		t.Fatalf("exact offset = %+v", got)
	}
	over := clampOffset(owed, Offset{InterestVND: 999_999, PrincipalVND: 9_000_000, AdvancesVND: 900_000})
	if over != (Offset{InterestVND: 270_573, PrincipalVND: 3_000_000, AdvancesVND: 400_000}) {
		t.Fatalf("over-asked offset = %+v", over)
	}
	if none := clampOffset(Balance{}, Offset{InterestVND: 5, PrincipalVND: 5, AdvancesVND: 5}); none.Total() != 0 {
		t.Fatalf("nothing owed but %+v", none)
	}
}

func TestInterestSurvivesHugeAmounts(t *testing.T) {
	book := loanBook{InterestBP: 10000, Deliveries: []bookDelivery{{ConfirmedAt: at(2026, 1, 1), AmountVND: maxMoney}}}
	if got := computeBalance(book, day(2027, 1, 1)); got.InterestVND != maxMoney {
		t.Fatalf("100 %% for a year = %d", got.InterestVND)
	}
}
