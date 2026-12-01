// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"math/big"
	"sort"
)

// The arithmetic of the ledger, as plain functions so every dong can be tested.
//
// Reading of the law used here, not yet confirmed by someone who knows cooperative law (see README):
//   - only the INTERNAL result (transactions with members) is distributed to members, by their use of services
//     (Law on Cooperatives 2023, article 86 as the spec reads it); the EXTERNAL result is not distributed;
//   - a share of the internal result (fund_bp) is kept in the cooperative's funds first;
//   - a loss is never distributed: a negative internal result distributes nothing.

// SettlementNet is what the cooperative pays the member for the season: sales less principal, interest and fee. A
// negative net is a shortfall the member still owes.
func SettlementNet(sales, principal, interest, fee int64) int64 {
	return sales - principal - interest - fee
}

// Distributable is the part of the internal result left for members after the funds, rounded down.
func Distributable(internal int64, fundBP int) int64 {
	if internal <= 0 {
		return 0
	}
	return mulDiv(internal, int64(10000-fundBP), 10000)
}

// mulDiv is a*b/c rounded down, without overflow (big integers: two amounts in dong can pass 2^63 when multiplied).
func mulDiv(a, b, c int64) int64 {
	n := new(big.Int).Mul(big.NewInt(a), big.NewInt(b))
	return n.Quo(n, big.NewInt(c)).Int64()
}

// Distribute divides the amount among the members in proportion to their usage, by the largest remainder method: each
// gets the rounded-down share, then the dong left over go one each to the largest remainders (ties by household id),
// so the lines add up to the amount exactly. A member without usage gets nothing; no usage at all gives no line.
func Distribute(amount int64, usage []Usage) []Line {
	var total int64
	for _, u := range usage {
		total += u.UsageVND
	}
	if total <= 0 || amount <= 0 {
		return nil
	}
	type part struct {
		line      Line
		remainder *big.Int
	}
	parts := make([]part, 0, len(usage))
	var given int64
	bigTotal := big.NewInt(total)
	for _, u := range usage {
		if u.UsageVND <= 0 {
			continue
		}
		n := new(big.Int).Mul(big.NewInt(amount), big.NewInt(u.UsageVND))
		q, r := new(big.Int).QuoRem(n, bigTotal, new(big.Int))
		parts = append(parts, part{Line{HouseholdID: u.HouseholdID, HouseholdName: u.HouseholdName, UsageVND: u.UsageVND, AmountVND: q.Int64()}, r})
		given += q.Int64()
	}
	sort.SliceStable(parts, func(i, j int) bool {
		if c := parts[i].remainder.Cmp(parts[j].remainder); c != 0 {
			return c > 0
		}
		return parts[i].line.HouseholdID < parts[j].line.HouseholdID
	})
	for i := 0; given < amount; i++ {
		parts[i%len(parts)].line.AmountVND++
		given++
	}
	lines := make([]Line, len(parts))
	for i, p := range parts {
		lines[i] = p.line
	}
	sort.Slice(lines, func(i, j int) bool { return lines[i].HouseholdID < lines[j].HouseholdID })
	return lines
}
