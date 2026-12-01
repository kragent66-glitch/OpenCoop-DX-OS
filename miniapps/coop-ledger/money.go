// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Money is whole dong and shares are basis points, read and written as Vietnamese text: dots between thousands,
// a decimal comma.

const maxMoney = 1_000_000_000_000_000 // 10^15 dong: far above any cooperative, far below int64 overflow in the gates

var (
	moneyPattern = regexp.MustCompile(`^\d{1,3}([. ]?\d{3})*$`)
	pctPattern   = regexp.MustCompile(`^\d{1,3}([.,]\d{1,2})?$`)
)

// parseMoney reads whole dong, with or without dots or spaces between thousands ("185000", "185.000", "1 250 000").
func parseMoney(value string) (int64, bool) {
	value = strings.TrimSpace(value)
	if !moneyPattern.MatchString(value) {
		return 0, false
	}
	n, err := strconv.ParseInt(strings.NewReplacer(".", "", " ", "").Replace(value), 10, 64)
	return n, err == nil && n > 0 && n <= maxMoney
}

// parseBP reads a percentage with up to two decimals ("5", "4,5", "12.25") as basis points.
func parseBP(value string) (int, bool) {
	value = strings.TrimSpace(value)
	if !pctPattern.MatchString(value) {
		return 0, false
	}
	whole, frac, _ := strings.Cut(strings.ReplaceAll(value, ",", "."), ".")
	for len(frac) < 2 {
		frac += "0"
	}
	w, _ := strconv.Atoi(whole)
	f, _ := strconv.Atoi(frac)
	return w*100 + f, true
}

func moneyText(v int64) string { return grouped(v) + " đ" }

// bpText writes basis points as a percentage with a decimal comma: 500 is "5 %", 450 is "4,5 %", 1225 is "12,25 %".
func bpText(bp int) string {
	out := strconv.Itoa(bp / 100)
	if frac := bp % 100; frac != 0 {
		out += "," + strings.TrimRight(strconv.Itoa(100 + frac)[1:], "0")
	}
	return out + " %"
}

func parseDay(value string) (time.Time, bool) {
	t, err := time.Parse(dateLayout, strings.TrimSpace(value))
	return t, err == nil
}

// vietnam is UTC+7 without daylight saving; the days of the app are Vietnamese calendar days.
var vietnam = time.FixedZone("ICT", 7*3600)

// vietnamDay is today's date in Vietnam, as a calendar date at midnight UTC (like a date column).
func vietnamDay(now time.Time) time.Time {
	y, m, d := now.In(vietnam).Date()
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}
