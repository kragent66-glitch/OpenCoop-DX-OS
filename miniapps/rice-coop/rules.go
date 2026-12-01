// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"fmt"
	"regexp"
	"time"
	_ "time/tzdata" // the run image has no zone database
	"unicode/utf8"
)

// The pure rules of the plugin. Dates are strings "YYYY-MM-DD": the ISO order is the calendar order, so a plain string
// comparison compares days. Nothing here reads a clock or a database.
const (
	measureBackDays = 3 // measured_on is within [today - 3, today]
	inputBackDays   = 7 // applied_on is within [today - 7, today]
	harvestBackDays = 7 // harvested_on is within [today - 7, today]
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

// StageDate is one milestone of the crop calendar.
type StageDate struct{ Stage, PlannedOn string }

// stageDates is the crop calendar of a planting sown on sowedOn that grows durationDays days (N, 80 to 150). The offsets are
// the practice defaults of the spec (not verified against an official source; the office may edit each date): with N between
// 80 and 150 every date is strictly after the one before. nil when the day is not a date or N is out of range.
func stageDates(sowedOn string, durationDays int) []StageDate {
	if addDays(sowedOn, 0) == "" || durationDays < 80 || durationDays > 150 {
		return nil
	}
	n := durationDays
	return []StageDate{
		{"SOWING", sowedOn},
		{"TILLERING", addDays(sowedOn, 20)},
		{"PANICLE", addDays(sowedOn, n-50)},
		{"FLOWERING", addDays(sowedOn, n-30)},
		{"RIPENING", addDays(sowedOn, n-15)},
		{"HARVEST", addDays(sowedOn, n)},
	}
}

// dueStages keeps the stages not done whose planned day is in [today, today + withinDays], in the order given.
func dueStages(stages []Stage, today string, withinDays int) []Stage {
	until := addDays(today, withinDays)
	var due []Stage
	for _, s := range stages {
		if s.DoneOn == "" && s.PlannedOn >= today && s.PlannedOn <= until {
			due = append(due, s)
		}
	}
	return due
}

// sowedOutsideSeason is the warning flag of a sowing: a late or early plot is stored, not refused.
func sowedOutsideSeason(s Season, sowedOn string) bool {
	return sowedOn < s.SowFrom || sowedOn > s.SowTo
}

var codePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$`)
var seasonCodePattern = regexp.MustCompile(`^[A-Z0-9][A-Z0-9-]{1,19}$`)

// rotationValid mirrors the table: RICE_ONLY has no pond; RICE_SHRIMP has none or a well-formed pond code (text only, it is
// not checked against shrimp-farm).
func rotationValid(rotation, pond string) bool {
	switch rotation {
	case "RICE_ONLY":
		return pond == ""
	case "RICE_SHRIMP":
		return pond == "" || codePattern.MatchString(pond)
	}
	return false
}

// awdVerdict answers the plot_awd check: may a reading be taken on this plot today? reasonVI is "" when yes.
func awdVerdict(p Plot, hasReadingOn bool) (ok bool, reasonVI string) {
	switch {
	case !p.Active:
		return false, "Thửa " + p.Code + " đã ngừng hoạt động."
	case !p.AWDEnrolled:
		return false, "Thửa " + p.Code + " không theo dõi AWD."
	case hasReadingOn:
		return false, "Thửa " + p.Code + " đã có số đo trong ngày này."
	}
	return true, ""
}

// lotCode is <PLOT>-<YYMMDD>-<n>; day is "YYYY-MM-DD".
func lotCode(plot, day string, n int) string {
	return fmt.Sprintf("%s-%s%s%s-%d", plot, day[2:4], day[5:7], day[8:10], n)
}

// harvestEvent is the event of a recorded lot: ids and kg only, no name, no money. A plot with no household sends a null id.
func harvestEvent(l RiceLot, householdID string) (topic, subject string, payload map[string]any) {
	var household any
	if householdID != "" {
		household = householdID
	}
	return "harvest_lot.recorded", "harvest_lot:" + l.Code,
		map[string]any{"lot_code": l.Code, "season_code": l.SeasonCode, "plot_code": l.PlotCode, "household_id": household, "weight_kg": l.WeightKg}
}

// validDate: a real day from the year 2000 on. Postgres refuses year 0, and an earlier year is a typing mistake for every date here.
func validDate(day string) bool {
	t, err := time.Parse(dateFormat, day)
	return err == nil && t.Year() >= 2000
}

func runes(s string) int { return utf8.RuneCountInString(s) }

// The validators check what the tables check, so a form gets a Vietnamese message and not a constraint error.

func validatePlot(p Plot) error {
	switch {
	case !codePattern.MatchString(p.Code):
		return &RuleError{"Mã thửa gồm chữ, số, gạch ngang hoặc gạch dưới, tối đa 40 ký tự."}
	case runes(p.Name) < 1 || runes(p.Name) > 80:
		return &RuleError{"Tên thửa từ 1 đến 80 ký tự."}
	case p.AreaM2 < 0 || p.AreaM2 > 2000000000:
		return &RuleError{"Diện tích không âm."}
	case !rotationValid(p.Rotation, p.ShrimpPondCode):
		return &RuleError{"Thửa lúa thuần không có ao tôm; luân canh lúa–tôm có mã ao gồm chữ, số, gạch ngang hoặc gạch dưới."}
	}
	return nil
}

func validateSeason(s Season) error {
	switch {
	case !seasonCodePattern.MatchString(s.Code):
		return &RuleError{"Mã vụ gồm chữ in hoa, số hoặc gạch ngang, từ 2 đến 20 ký tự."}
	case runes(s.Name) < 1 || runes(s.Name) > 80:
		return &RuleError{"Tên vụ từ 1 đến 80 ký tự."}
	case !validDate(s.SowFrom) || !validDate(s.SowTo) || s.SowTo < s.SowFrom:
		return &RuleError{"Khung xuống giống phải có ngày bắt đầu và ngày kết thúc hợp lệ, ngày kết thúc không trước ngày bắt đầu."}
	}
	return nil
}

func validatePlanting(p Planting) error {
	switch {
	case runes(p.Variety) < 1 || runes(p.Variety) > 60:
		return &RuleError{"Giống lúa từ 1 đến 60 ký tự."}
	case p.DurationDays < 80 || p.DurationDays > 150:
		return &RuleError{"Thời gian sinh trưởng từ 80 đến 150 ngày."}
	case !validDate(p.SowedOn):
		return &RuleError{"Ngày sạ không hợp lệ."}
	case p.ShrimpSeasonCode != "" && runes(p.ShrimpSeasonCode) > 40:
		return &RuleError{"Mã vụ tôm tối đa 40 ký tự."}
	}
	return nil
}

var inputKinds = map[string]bool{"SEED": true, "FERTILIZER": true, "PESTICIDE": true, "OTHER": true}
var inputUnits = map[string]bool{"kg": true, "g": true, "l": true, "ml": true}

// validateInput: the amount stays inside numeric(12,3) and at least one thousandth, so rounding cannot make it zero.
func validateInput(in InputInput) error {
	switch {
	case !inputKinds[in.Kind]:
		return &RuleError{"Loại vật tư không hợp lệ."}
	case runes(in.Product) < 1 || runes(in.Product) > 120:
		return &RuleError{"Tên vật tư từ 1 đến 120 ký tự."}
	case !inputUnits[in.Unit]:
		return &RuleError{"Đơn vị là kg, g, l hoặc ml."}
	case !(in.Amount >= 0.001 && in.Amount < 999999999):
		return &RuleError{"Lượng từ 0,001 đến dưới 999999999."}
	}
	return nil
}

func validateReading(in ReadingInput) error {
	switch {
	case in.LevelCm < -50 || in.LevelCm > 50:
		return &RuleError{"Mực nước từ −50 đến +50 cm so với mặt ruộng."}
	case (in.Source != "form" && in.Source != "message") || (in.Source == "message") != (in.ApprovedBySub != ""):
		return &RuleError{"Nguồn số đo không hợp lệ: số đo từ tin nhắn phải có người duyệt."}
	case runes(in.PhotoKey) > 200:
		return &RuleError{"Khoá ảnh tối đa 200 ký tự."}
	}
	return nil
}

func validateLot(in LotInput) error {
	switch {
	case in.WeightKg < 1 || in.WeightKg > 200000:
		return &RuleError{"Khối lượng từ 1 đến 200000 kg."}
	case in.MoisturePct != nil && !(*in.MoisturePct >= 5 && *in.MoisturePct <= 40):
		return &RuleError{"Độ ẩm từ 5 đến 40 %."}
	}
	return nil
}
