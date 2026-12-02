// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"math/big"
	"sort"
	"time"
)

// Interest and balances (spec 2026-12-02, section 14). Interest is simple and daily:
//
//	interest = amount x interest_bp_per_year / 10000 x real days / 365, rounded down to the dong for every part.
//
// A delivery runs from the Vietnamese day its member confirmed it to the day a repayment paid it, or to as_of for what is
// left. A principal repayment pays the oldest delivery first. Electricity advances carry no interest. Interest is paid
// only by a settlement offset, so a manual repayment never lowers it.

type datedAmount struct {
	On        time.Time
	AmountVND int64
}

type bookDelivery struct {
	ConfirmedAt time.Time
	AmountVND   int64
}

type bookRepayment struct {
	PaidOn       time.Time
	PrincipalVND int64
	InterestVND  int64
}

// loanBook is everything the balance of one contract is computed from. Advances are the household's, not the contract's.
type loanBook struct {
	InterestBP        int
	Deliveries        []bookDelivery // confirmed ones, oldest first
	Repayments        []bookRepayment
	Advances          []datedAmount
	AdvanceRepayments []datedAmount // advances paid back by hand or by a settlement offset, on any contract of the household
}

// Balance is what a contract and its household owe on one day.
type Balance struct {
	PrincipalVND int64
	InterestVND  int64
	AdvancesVND  int64
}

// Offset is the part of a season settlement that pays debt; the amounts come from coop-ledger.
type Offset struct {
	InterestVND  int64
	PrincipalVND int64
	AdvancesVND  int64
}

func (o Offset) Total() int64 { return o.InterestVND + o.PrincipalVND + o.AdvancesVND }

// clampOffset keeps an offset to what is owed, taking interest first, then principal, then advances.
func clampOffset(owed Balance, asked Offset) Offset {
	return Offset{
		InterestVND:  min(asked.InterestVND, owed.InterestVND),
		PrincipalVND: min(asked.PrincipalVND, owed.PrincipalVND),
		AdvancesVND:  min(asked.AdvancesVND, owed.AdvancesVND),
	}
}

// simpleInterest is amount x bp / 10000 x days / 365, rounded down. big.Int keeps a 10^15 dong amount from overflowing.
func simpleInterest(amount int64, bp int, days int) int64 {
	if amount <= 0 || bp <= 0 || days <= 0 {
		return 0
	}
	n := new(big.Int).Mul(big.NewInt(amount), big.NewInt(int64(bp)))
	n.Mul(n, big.NewInt(int64(days)))
	return n.Div(n, big.NewInt(10000*365)).Int64()
}

func daysBetween(from, to time.Time) int { return int(to.Sub(from).Hours() / 24) } // both are midnight UTC dates

// computeBalance is the balance on asOf (a calendar date at midnight UTC). Deliveries, repayments and advances dated after it
// do not exist yet.
func computeBalance(b loanBook, asOf time.Time) Balance {
	type chunk struct {
		day       time.Time
		remaining int64
	}
	var chunks []chunk
	for _, d := range b.Deliveries {
		if day := vietnamDay(d.ConfirmedAt); !day.After(asOf) {
			chunks = append(chunks, chunk{day, d.AmountVND})
		}
	}
	sort.SliceStable(chunks, func(i, j int) bool { return chunks[i].day.Before(chunks[j].day) })
	repayments := append([]bookRepayment(nil), b.Repayments...)
	sort.SliceStable(repayments, func(i, j int) bool { return repayments[i].PaidOn.Before(repayments[j].PaidOn) })
	var accrued, paid int64
	for _, r := range repayments {
		if r.PaidOn.After(asOf) {
			continue
		}
		paid += r.InterestVND
		left := r.PrincipalVND
		for i := range chunks {
			if left == 0 {
				break
			}
			take := min(left, chunks[i].remaining)
			accrued += simpleInterest(take, b.InterestBP, daysBetween(chunks[i].day, r.PaidOn))
			chunks[i].remaining -= take
			left -= take
		}
	}
	var out Balance
	for _, c := range chunks {
		out.PrincipalVND += c.remaining
		accrued += simpleInterest(c.remaining, b.InterestBP, daysBetween(c.day, asOf))
	}
	out.InterestVND = max(0, accrued-paid)
	for _, a := range b.Advances {
		if !a.On.After(asOf) {
			out.AdvancesVND += a.AmountVND
		}
	}
	for _, a := range b.AdvanceRepayments {
		if !a.On.After(asOf) {
			out.AdvancesVND -= a.AmountVND
		}
	}
	out.AdvancesVND = max(0, out.AdvancesVND)
	return out
}
