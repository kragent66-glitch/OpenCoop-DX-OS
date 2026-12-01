// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"
	"time"
	_ "time/tzdata" // the run image has no zone database
	"unicode/utf8"
)

// The pure rules of the plugin. Dates are strings "YYYY-MM-DD": the ISO order is the calendar order, so a plain string
// comparison compares days. Nothing here reads a clock or a database.
const (
	harvestBackDays = 3  // harvested_on is within [today - 3, today]
	sprayBackDays   = 7  // sprayed_on is within [today - 7, today]
	maxLotsPerBatch = 40 // harvest lots in one export batch
	dateFormat      = "2006-01-02"
)

// addDays moves a day by n days; "" when day is not a valid date.
func addDays(day string, n int) string {
	t, err := time.Parse(dateFormat, day)
	if err != nil {
		return ""
	}
	return t.AddDate(0, 0, n).Format(dateFormat)
}

// vnDay is the calendar day in Vietnam of an instant.
func vnDay(t time.Time) string {
	zone, err := time.LoadLocation("Asia/Ho_Chi_Minh")
	if err != nil {
		zone = time.FixedZone("ICT", 7*3600) // shortcut: Vietnam has no daylight saving time; time/tzdata makes this unreachable
	}
	return t.In(zone).Format(dateFormat)
}

// inWindow reports whether day is a valid date in [today - backDays, today].
func inWindow(day, today string, backDays int) bool {
	if _, err := time.Parse(dateFormat, day); err != nil {
		return false
	}
	return day >= addDays(today, -backDays) && day <= today
}

// phiClearOn is the PHI gate. A lot of day may be taken when day is on or after the latest phi_until of every spray that
// is not void, whatever the date of the spray: a spray recorded late, dated after the lot day, still blocks the lot.
// until and product name the spray that holds the longest; until is "" when nothing was sprayed.
// Unlike dragon-fruit's CheckPHI there is no market, no ban list and no 365-day look-back: one interval per product.
func phiClearOn(sprays []Spray, day string) (ok bool, until, product string) {
	for _, s := range sprays {
		if s.Voided {
			continue
		}
		if u := addDays(s.SprayedOn, s.PhiDays); u > until {
			until, product = u, s.ProductName
		}
	}
	return day >= until, until, product
}

// breachedLots returns the codes of the lots that a non-void spray of the same block puts inside its period
// (phi_until later than the harvest day). The caller passes the sprays and lots of one block.
func breachedLots(sprays []Spray, lots []HarvestLot) []string {
	var latest string
	for _, s := range sprays {
		if !s.Voided {
			if u := addDays(s.SprayedOn, s.PhiDays); u > latest {
				latest = u
			}
		}
	}
	var codes []string
	for _, l := range lots {
		if latest > l.HarvestedOn {
			codes = append(codes, l.Code)
		}
	}
	return codes
}

// needsIrradiation: the United States and Australia want an irradiation record before a batch is closed.
func needsIrradiation(market string) bool { return market == "US" || market == "AU" }

// closeProblem says in Vietnamese why a batch cannot be closed, or "" when it can. The dose is only recorded, not
// compared with a limit (the limits of the importing countries are not verified).
func closeProblem(b ExportBatch, lots []HarvestLot) string {
	if b.Status == "CLOSED" {
		return "Lô xuất khẩu đã đóng."
	}
	if len(lots) == 0 {
		return "Lô xuất khẩu chưa có lô thu hoạch nào."
	}
	if len(lots) > maxLotsPerBatch {
		return fmt.Sprintf("Một lô xuất khẩu có tối đa %d lô thu hoạch.", maxLotsPerBatch)
	}
	var bad []string
	for _, l := range lots {
		if l.PhiBreach {
			bad = append(bad, l.Code)
		}
	}
	if len(bad) > 0 {
		return "Lô thu hoạch vi phạm thời gian cách ly, không đóng được: " + strings.Join(bad, ", ") + "."
	}
	if i := b.Irradiation; needsIrradiation(b.Market) && (i == nil || i.Facility == "" || i.On == "" || i.DoseKgy <= 0 || i.CertNo == "") {
		return "Thị trường " + b.Market + " cần đủ hồ sơ chiếu xạ: cơ sở, ngày, liều (kGy) và số giấy chứng nhận."
	}
	return ""
}

// lotCode is <BLOCK>-<YYMMDD>-<n>; day is "YYYY-MM-DD".
func lotCode(block, day string, n int) string {
	return fmt.Sprintf("%s-%s-%d", block, strings.ReplaceAll(day, "-", "")[2:], n)
}

// batchCode is <HTX>-XK-YYYYMMDD-<n>.
func batchCode(htx, day string, n int) string {
	return fmt.Sprintf("%s-XK-%s-%d", htx, strings.ReplaceAll(day, "-", ""), n)
}

// exportEvent is the event of a closed batch: the quantity by household (householdOf maps a block code to its household
// id; a block without a household goes in one line with a null id), no names, no money. Lines are ordered by household
// id with the null one last, so the same batch always gives the same payload.
func exportEvent(b ExportBatch, lots []HarvestLot, householdOf map[string]string) (topic, subject string, payload map[string]any) {
	byHousehold := map[string]int{}
	total := 0
	for _, l := range lots {
		byHousehold[householdOf[l.BlockCode]] += l.QuantityKg
		total += l.QuantityKg
	}
	ids := make([]string, 0, len(byHousehold))
	for id := range byHousehold {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { // "" (no household) last
		if (ids[i] == "") != (ids[j] == "") {
			return ids[j] == ""
		}
		return ids[i] < ids[j]
	})
	lines := make([]map[string]any, 0, len(ids))
	for _, id := range ids {
		var household any
		if id != "" {
			household = id
		}
		lines = append(lines, map[string]any{"household_id": household, "quantity_kg": byHousehold[id]})
	}
	return "export_batch.closed", "export_batch:" + b.Code,
		map[string]any{"batch_code": b.Code, "market": b.Market, "total_kg": total, "lines": lines}
}

var blockCodePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$`)

const defaultVariety = "Vải thiều Thanh Hà"

const maxInt4 = 2147483647 // the largest value of the int4 columns (area_m2, tree_count)

// sprayDoseOK and irradiationDoseOK are written so that NaN and Inf fail: every comparison with NaN is false, and the
// values must also survive the rounding to the column scale (numeric(10,2) and numeric(6,3)) as something above 0.
func sprayDoseOK(x float64) bool { return math.Round(x*100) >= 1 && x <= 99999999 }

func irradiationDoseOK(x float64) bool { return math.Round(x*1000) >= 1 && x <= 999 }

// irradiationDayOK: a real day from the year 2000 to 2100 (Go reads year 0, the database refuses it).
func irradiationDayOK(day string) bool {
	if _, err := time.Parse(dateFormat, day); err != nil {
		return false
	}
	return day >= "2000-01-01" && day <= "2100-12-31"
}

// validateBlock checks the block the way its table does (so the form gets a message, not a constraint error) and fills the default variety.
func validateBlock(b *Block) error {
	if b.Variety == "" {
		b.Variety = defaultVariety
	}
	switch {
	case !blockCodePattern.MatchString(b.Code):
		return &RuleError{"Mã khối gồm chữ, số, gạch ngang hoặc gạch dưới, tối đa 40 ký tự."}
	case utf8.RuneCountInString(b.Name) < 1 || utf8.RuneCountInString(b.Name) > 80:
		return &RuleError{"Tên khối từ 1 đến 80 ký tự."}
	case b.AreaM2 < 0 || b.TreeCount < 0 || b.AreaM2 > maxInt4 || b.TreeCount > maxInt4:
		return &RuleError{"Diện tích và số cây từ 0 đến 2147483647."}
	case utf8.RuneCountInString(b.Variety) > 60 || utf8.RuneCountInString(b.PUC) > 40 || utf8.RuneCountInString(b.GlobalGAP) > 60:
		return &RuleError{"Giống tối đa 60, mã vùng trồng tối đa 40, số GlobalGAP tối đa 60 ký tự."}
	}
	return nil
}
