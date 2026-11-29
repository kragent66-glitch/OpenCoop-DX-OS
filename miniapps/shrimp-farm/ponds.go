// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Safe water limits (spec 4.6): dissolved oxygen below 4 mg/L is an alert, pH outside 7.5 to 8.5 a warning.
const (
	lowOxygenMgL = 4.0
	phLow        = 7.5
	phHigh       = 8.5
)

// pondCodePattern is the core's rule for an asset code; checking it here keeps a bad code from reaching a core URL.
var pondCodePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$`)

// ValidPondCode reports whether code can be a pond code (Go's $ matches only at the very end, so "A1\n" is refused).
func ValidPondCode(code string) bool {
	return pondCodePattern.MatchString(code)
}

// WaterStatus is how a pond looks from its newest readings.
type WaterStatus string

const (
	StatusOK    WaterStatus = "ok"
	StatusWarn  WaterStatus = "warn"
	StatusAlert WaterStatus = "alert"
)

// Assess judges the newest readings; a sensor with no reading counts as fine.
func Assess(l Latest) WaterStatus {
	if l.DissolvedOxygen != nil && *l.DissolvedOxygen < lowOxygenMgL {
		return StatusAlert
	}
	if l.PH != nil && (*l.PH < phLow || *l.PH > phHigh) {
		return StatusWarn
	}
	return StatusOK
}

// Summary describes the readings of one sensor over a period.
type Summary struct {
	Count         int
	Min, Max, Avg float64
	Latest        float64
	LatestAt      time.Time
}

// Summarize reduces readings (newest first, as the core returns them) to a few numbers.
func Summarize(readings []Reading) Summary {
	if len(readings) == 0 {
		return Summary{}
	}
	s := Summary{Count: len(readings), Min: readings[0].Value, Max: readings[0].Value, Latest: readings[0].Value, LatestAt: readings[0].TS}
	total := 0.0
	for _, r := range readings {
		total += r.Value
		s.Min = min(s.Min, r.Value)
		s.Max = max(s.Max, r.Value)
	}
	s.Avg = total / float64(len(readings))
	return s
}

// AverageOf returns the mean of the readings, and false when there are none (no reading is not a low reading).
func AverageOf(readings []Reading) (float64, bool) {
	if len(readings) == 0 {
		return 0, false
	}
	return Summarize(readings).Avg, true
}

// ---- the pages of the ponds and the dashboard card list ----

const (
	maxPondNameChars = 80
	maxAreaM2        = 10000000
	readingsWindow   = 24 * time.Hour
)

// sensors are the four water sensors of a pond, in the order of the pond page (names as in app.yaml).
var sensors = []struct{ Name, Label, Unit string }{
	{"dissolved_oxygen", "Oxy hòa tan", "mg/L"},
	{"ph", "pH", ""},
	{"salinity", "Độ mặn", "ppt"},
	{"water_temp", "Nhiệt độ nước", "°C"},
}

var statusLabels = map[WaterStatus]string{StatusOK: "Ổn định", StatusWarn: "Chú ý", StatusAlert: "Cảnh báo"}

// number formats a reading or a weight with one decimal.
func number(v float64) string { return strconv.FormatFloat(v, 'f', 1, 64) }

func numberOrDash(v *float64) string {
	if v == nil {
		return "–"
	}
	return number(*v)
}

// PondRow is one line of the pond list.
type PondRow struct {
	Pond        Pond
	Status      WaterStatus
	StatusLabel string
	DO, PH      string
	Salinity    string
	WaterTemp   string
}

// PondsPage is the data of the pond list.
type PondsPage struct {
	Rows    []PondRow
	CanEdit bool
}

// pondRows joins the ponds with their newest readings. The core being down is not fatal: the rows come without readings.
func (s *Server) pondRows(r *http.Request, c Claims) ([]PondRow, bool, error) {
	ponds, err := s.store.ListPonds(r.Context(), c.Htx)
	if err != nil {
		return nil, false, err
	}
	latest, coreErr := s.core.LatestByPond(r.Context(), userCaller(r))
	if coreErr != nil {
		s.logf("latest readings: %v", coreErr)
	}
	rows := make([]PondRow, 0, len(ponds))
	for _, p := range ponds {
		l := latest[p.Code]
		row := PondRow{Pond: p, Status: Assess(l), DO: numberOrDash(l.DissolvedOxygen), PH: numberOrDash(l.PH),
			Salinity: numberOrDash(l.Salinity), WaterTemp: numberOrDash(l.WaterTemp)}
		row.StatusLabel = statusLabels[row.Status]
		rows = append(rows, row)
	}
	return rows, coreErr == nil, nil
}

func (s *Server) pondsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	rows, coreOK, err := s.pondRows(r, c)
	if err != nil {
		s.serverError(w, "list ponds", err)
		return
	}
	notice := ""
	if !coreOK {
		notice = "Chưa lấy được số đo từ lõi, nên chưa đánh giá được tình trạng nước."
	}
	s.render(w, r, status, "ponds", "Ao nuôi", errMsg, notice, PondsPage{Rows: rows, CanEdit: c.Has("manager") || c.Has("officer")})
}

func (s *Server) listPonds(w http.ResponseWriter, r *http.Request, c Claims) {
	s.pondsPage(w, r, c, http.StatusOK, "")
}

// savePond adds a pond or changes one (the code names it): the core first, so the sensors can publish, then the table.
func (s *Server) savePond(w http.ResponseWriter, r *http.Request, c Claims) {
	code, name := r.Form.Get("code"), strings.TrimSpace(r.Form.Get("name"))
	area, areaErr := strconv.Atoi(strings.TrimSpace(r.Form.Get("area_m2")))
	switch {
	case !ValidPondCode(code):
		s.pondsPage(w, r, c, http.StatusUnprocessableEntity, `Mã ao gồm chữ, số, "-" hoặc "_", bắt đầu bằng chữ hoặc số, tối đa 40 ký tự.`)
		return
	case name == "" || utf8.RuneCountInString(name) > maxPondNameChars:
		s.pondsPage(w, r, c, http.StatusUnprocessableEntity, "Tên ao gồm 1 đến 80 ký tự.")
		return
	case areaErr != nil || area < 0 || area > maxAreaM2:
		s.pondsPage(w, r, c, http.StatusUnprocessableEntity, "Diện tích là số nguyên mét vuông, từ 0 trở lên.")
		return
	}
	if err := s.core.RegisterPond(r.Context(), userCaller(r), code, name, area); err != nil {
		s.logf("register pond: %v", err)
		s.pondsPage(w, r, c, http.StatusBadGateway, "Lõi chưa nhận ao này, thử lại sau.")
		return
	}
	if err := s.store.SavePond(r.Context(), c.Htx, Pond{Code: code, Name: name, AreaM2: area}); err != nil {
		s.serverError(w, "save pond", err)
		return
	}
	s.redirect(w, r, "/ponds")
}

// SensorView is one sensor of the pond page.
type SensorView struct {
	Label   string
	Unit    string
	Summary Summary
	Failed  bool
}

// PondPage is the data of the page of one pond.
type PondPage struct {
	Pond        Pond
	Status      WaterStatus
	StatusLabel string
	Sensors     []SensorView
	CanEdit     bool
}

func (s *Server) showPond(w http.ResponseWriter, r *http.Request, c Claims) {
	code := r.PathValue("code")
	if !ValidPondCode(code) {
		http.NotFound(w, r)
		return
	}
	pond, found, err := s.store.GetPond(r.Context(), c.Htx, code)
	if err != nil {
		s.serverError(w, "get pond", err)
		return
	}
	if !found {
		http.NotFound(w, r)
		return
	}
	page := PondPage{Pond: pond, CanEdit: c.Has("manager") || c.Has("officer")}
	var latest Latest
	for _, sensor := range sensors {
		view := SensorView{Label: sensor.Label, Unit: sensor.Unit}
		readings, err := s.core.PondReadings(r.Context(), userCaller(r), code, sensor.Name, s.cfg.Now().Add(-readingsWindow))
		if err != nil {
			s.logf("readings of %s: %v", sensor.Name, err)
			view.Failed = true
		}
		view.Summary = Summarize(readings)
		if view.Summary.Count > 0 {
			newest := view.Summary.Latest
			switch sensor.Name {
			case "dissolved_oxygen":
				latest.DissolvedOxygen = &newest
			case "ph":
				latest.PH = &newest
			}
		}
		page.Sensors = append(page.Sensors, view)
	}
	page.Status = Assess(latest)
	page.StatusLabel = statusLabels[page.Status]
	s.render(w, r, http.StatusOK, "pond", "Ao "+pond.Name, "", "", page)
}

func (s *Server) deactivatePond(w http.ResponseWriter, r *http.Request, c Claims) {
	code := r.PathValue("code")
	if !ValidPondCode(code) {
		http.NotFound(w, r)
		return
	}
	_, found, err := s.store.GetPond(r.Context(), c.Htx, code)
	if err != nil {
		s.serverError(w, "get pond", err)
		return
	}
	if !found {
		http.NotFound(w, r)
		return
	}
	if err := s.core.RetirePond(r.Context(), userCaller(r), code); err != nil {
		s.logf("retire pond: %v", err)
		s.pondsPage(w, r, c, http.StatusBadGateway, "Lõi chưa ngừng được ao này, thử lại sau.")
		return
	}
	if err := s.store.DeactivatePond(r.Context(), c.Htx, code); err != nil {
		s.serverError(w, "deactivate pond", err)
		return
	}
	s.redirect(w, r, "/ponds")
}

// card is one dashboard card (docs/miniapps.md, "Bảng số liệu của plugin").
type card struct {
	Label  string `json:"label_vi"`
	Value  any    `json:"value"`
	Unit   string `json:"unit,omitempty"`
	Status string `json:"status"`
	Href   string `json:"href"`
}

// dashboard answers the cards of the overview: active ponds, ponds needing attention, this month's harvest.
func (s *Server) dashboard(w http.ResponseWriter, r *http.Request, c Claims) {
	rows, coreOK, err := s.pondRows(r, c)
	if err != nil {
		s.serverError(w, "list ponds", err)
		return
	}
	active, attention, worst := 0, 0, StatusOK
	for _, row := range rows {
		if !row.Pond.Active {
			continue
		}
		active++
		if row.Status != StatusOK {
			attention++
		}
		if row.Status == StatusAlert || (row.Status == StatusWarn && worst == StatusOK) {
			worst = row.Status
		}
	}
	today := vietnamDay(s.cfg.Now())
	monthStart := time.Date(today.Year(), today.Month(), 1, 0, 0, 0, 0, time.UTC)
	lots, kg, err := s.store.HarvestTotals(r.Context(), c.Htx, monthStart, monthStart.AddDate(0, 1, 0))
	if err != nil {
		s.serverError(w, "harvest totals", err)
		return
	}
	attentionCard := card{Label: "Ao cần chú ý", Value: attention, Unit: "ao", Status: string(worst), Href: "/ponds"}
	if !coreOK {
		attentionCard.Value, attentionCard.Unit, attentionCard.Status = "chưa rõ", "", string(StatusWarn) // the core did not answer
	}
	writeJSON(w, http.StatusOK, map[string]any{"cards": []card{
		{Label: "Ao đang nuôi", Value: active, Unit: "ao", Status: "ok", Href: "/ponds"},
		attentionCard,
		{Label: "Thu hoạch tháng này", Value: math.Round(kg*10) / 10, Unit: "kg", Status: "ok", Href: "/harvests"},
		{Label: "Lô tháng này", Value: lots, Unit: "lô", Status: "ok", Href: "/harvests"},
	}})
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
