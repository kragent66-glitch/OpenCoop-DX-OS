// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"html/template"
	"regexp"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata" // the run image has no zone database
)

// vietnam is the time zone of the cooperatives; "today", the harvest date and the lot date follow it.
var vietnam = func() *time.Location {
	zone, err := time.LoadLocation("Asia/Ho_Chi_Minh")
	if err != nil {
		panic(err) // time/tzdata is linked in, so this does not happen
	}
	return zone
}()

const dateLayout = "2006-01-02"

// vietnamDay is the calendar date of t in Vietnam, as midnight UTC (the form every date in this plugin takes).
func vietnamDay(t time.Time) time.Time {
	y, m, d := t.In(vietnam).Date()
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}

// parseDay reads a date input (YYYY-MM-DD) as midnight UTC.
func parseDay(raw string) (time.Time, bool) {
	day, err := time.Parse(dateLayout, strings.TrimSpace(raw))
	return day, err == nil
}

// codePattern is the rule of every code the plugin keeps (orchard, cycle, cold room): it is also the core's rule for an
// asset code, so a code never needs escaping in a URL.
var codePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$`)

// certCodePattern is the rule of a PUC or PHC code, which official codes write with dots (for example VN.BT.001).
var certCodePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$`)

// marketPattern is a market code: two capital letters (VN, CN, EU, US, JP, KR).
var marketPattern = regexp.MustCompile(`^[A-Z]{2}$`)

var uuidPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// ValidCode reports whether code can be an orchard, cycle or cold room code (Go's $ matches only at the very end).
func ValidCode(code string) bool { return codePattern.MatchString(code) }

// number formats a weight or an amount with one decimal.
func number(v float64) string { return strconv.FormatFloat(v, 'f', 1, 64) }

// vnd formats a whole number of dong with dots between thousands, as Vietnamese invoices write it.
func vnd(v int64) string {
	raw := strconv.FormatInt(v, 10)
	negative := strings.HasPrefix(raw, "-")
	raw = strings.TrimPrefix(raw, "-")
	var out []byte
	for i := range raw {
		if i > 0 && (len(raw)-i)%3 == 0 {
			out = append(out, '.')
		}
		out = append(out, raw[i])
	}
	if negative {
		return "-" + string(out)
	}
	return string(out)
}

// varietyLabels are the Vietnamese names of the varieties.
var varietyLabels = map[string]string{"white": "Ruột trắng", "red": "Ruột đỏ", "yellow": "Vỏ vàng"}

// cycleKindLabels and cycleStatusLabels name the flowering cycles on the pages.
var (
	cycleKindLabels   = map[string]string{"NATURAL": "Tự nhiên", "LIGHTING": "Chong đèn"}
	cycleStatusLabels = map[string]string{"OPEN": "Đang ra hoa", "HARVESTING": "Đang thu", "CLOSED": "Đã đóng"}
)

// templateFuncs are the helpers of the page templates. Dates are calendar dates (midnight UTC).
var templateFuncs = template.FuncMap{
	"number":    number,
	"vnd":       vnd,
	"thousands": func(n int) string { return vnd(int64(n)) },
	"tempX":     tempX,
	"tempW":     func(lo, hi float64) string { return strconv.FormatFloat(tempPos(hi)-tempPos(lo), 'f', 1, 64) },
	"day":       func(t time.Time) string { return t.Format("02/01/2006") },
	"day2":      func(t time.Time) string { return t.Format(dateLayout) }, // the value of a date input
	"variety":   func(v string) string { return varietyLabels[v] },
	"kind":      func(k string) string { return cycleKindLabels[k] },
	"status":    func(s string) string { return cycleStatusLabels[s] },
	"activity":  func(a string) string { return activityLabels[a] },
	"join":      strings.Join,
	"has": func(list []string, item string) bool {
		for _, v := range list {
			if v == item {
				return true
			}
		}
		return false
	},
	// groups splits a long hash into words of 8, so it wraps on a phone instead of widening the page.
	"groups": func(hash string) string {
		var words []string
		for len(hash) > 8 {
			words, hash = append(words, hash[:8]), hash[8:]
		}
		return strings.Join(append(words, hash), " ")
	},
}

// The temperature bar of the public page: 0 to 15 °C drawn over 500 units from x = 10, clamped to the bar. The SVG
// takes its geometry as attributes, since the page's CSP forbids style attributes.
const (
	tempBarX     = 10.0
	tempBarWidth = 500.0
	tempBarMaxC  = 15.0
)

func tempPos(c float64) float64 {
	return tempBarX + max(0, min(tempBarMaxC, c))/tempBarMaxC*tempBarWidth
}

func tempX(c float64) string { return strconv.FormatFloat(tempPos(c), 'f', 1, 64) }
