// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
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

// freshFor is how long a reading counts as current: an older one says nothing about the water now.
const freshFor = 60 * time.Minute

// WaterStatus is how a pond looks from its newest readings.
type WaterStatus string

const (
	StatusOK      WaterStatus = "ok"
	StatusWarn    WaterStatus = "warn"
	StatusAlert   WaterStatus = "alert"
	StatusStale   WaterStatus = "stale"   // readings exist but none is current
	StatusUnknown WaterStatus = "unknown" // no reading yet
)

func isFresh(s *Sample, now time.Time) bool { return s != nil && now.Sub(s.At) <= freshFor }

// Assess judges the readings of the last 60 minutes only: dissolved oxygen under 4 mg/L is an alert, pH outside
// 7.5 to 8.5 a warning, and the pond is fine only when its dissolved oxygen is current and in range. Old readings are not judged, and no reading is not "fine".
func Assess(l Latest, now time.Time) WaterStatus {
	do, ph := l.DissolvedOxygen, l.PH
	if isFresh(do, now) && do.Value < lowOxygenMgL {
		return StatusAlert
	}
	if isFresh(ph, now) && (ph.Value < phLow || ph.Value > phHigh) {
		return StatusWarn
	}
	// Dissolved oxygen is the alert sensor: without a current reading of it the pond is never "ok", whatever pH says.
	switch {
	case isFresh(do, now):
		return StatusOK
	case do != nil:
		return StatusStale
	default:
		return StatusUnknown
	}
}

// describe is the text of one sensor in a table cell.
func describe(s *Sample, now time.Time) string {
	switch {
	case s == nil:
		return "Chưa có số đo"
	case isFresh(s, now):
		return number(s.Value)
	case s.At.IsZero():
		return "Số đo cũ: " + number(s.Value)
	default:
		return "Số đo cũ: " + number(s.Value) + " lúc " + s.At.In(vietnam).Format("15:04 02/01")
	}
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
	recentReadings   = 100 // the newest readings of each sensor the pond page shows
)

// sensors are the four water sensors of a pond, in the order of the pond page (names as in app.yaml).
var sensors = []struct{ Name, Label, Unit string }{
	{"dissolved_oxygen", "Oxy hòa tan", "mg/L"},
	{"ph", "pH", ""},
	{"salinity", "Độ mặn", "ppt"},
	{"water_temp", "Nhiệt độ nước", "°C"},
}

var statusLabels = map[WaterStatus]string{StatusOK: "Ổn định", StatusWarn: "Chú ý", StatusAlert: "Cảnh báo", StatusStale: "Số đo cũ", StatusUnknown: "Chưa có số đo"}

// number formats a reading or a weight with one decimal.
func number(v float64) string { return strconv.FormatFloat(v, 'f', 1, 64) }

// PondRow is one line of the pond list.
type PondRow struct {
	Pond        Pond
	Status      WaterStatus
	StatusLabel string
	DO, PH      string
	Salinity    string
	WaterTemp   string
	Household   string // the household's name, "" when none is set or the core did not answer
	ModeLabel   string
}

// PondForm is what the add and edit forms of a pond offer: the canal routes and the households to choose from.
type PondForm struct {
	Canals          []CanalRoute
	Households      []Household
	HouseholdsKnown bool // false when the core did not answer: the household can then not be changed
	Modes           []Option
}

// PondsPage is the data of the pond list.
type PondsPage struct {
	Rows    []PondRow
	CanEdit bool
	Form    PondForm
}

// Option is one choice of a select.
type Option struct{ Value, Label string }

var (
	farmingModes = []Option{{ModeIntensive, "Thâm canh"}, {ModeExtensive, "Quảng canh cải tiến"}}
	modeLabels   = map[string]string{ModeIntensive: "Thâm canh", ModeExtensive: "Quảng canh cải tiến"}
)

const maxRegNoChars = 40

// hasuraRole is the role the households query is sent with: the highest the caller has, since Hasura reads one role.
func hasuraRole(c Claims) string {
	for _, role := range []string{"manager", "officer", "farmer"} {
		if c.Has(role) {
			return role
		}
	}
	return ""
}

// households reads the households the caller may see; a core that does not answer is logged and gives none.
func (s *Server) households(r *http.Request, c Claims) ([]Household, bool) {
	list, err := s.core.Households(r.Context(), r.Header.Get("Authorization"), hasuraRole(c))
	if err != nil {
		s.logf("households: %v", err)
		return nil, false
	}
	return list, true
}

func findHousehold(list []Household, id string) (Household, bool) {
	for _, h := range list {
		if h.ID == id {
			return h, true
		}
	}
	return Household{}, false
}

func householdName(list []Household, id string) string {
	for _, h := range list {
		if h.ID == id {
			return h.Name
		}
	}
	return ""
}

// pondForm gathers what the pond forms offer. Only the manager and the officer edit ponds, so only they pay for it.
func (s *Server) pondForm(r *http.Request, c Claims, households []Household, known bool) (PondForm, error) {
	canals, err := s.store.ListCanals(r.Context(), c.Htx)
	if err != nil {
		return PondForm{}, err
	}
	return PondForm{Canals: canals, Households: households, HouseholdsKnown: known, Modes: farmingModes}, nil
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
		l, now := latest[p.Code], s.cfg.Now()
		row := PondRow{Pond: p, Status: Assess(l, now), DO: describe(l.DissolvedOxygen, now), PH: describe(l.PH, now),
			Salinity: describe(l.Salinity, now), WaterTemp: describe(l.WaterTemp, now), ModeLabel: modeLabels[p.FarmingMode]}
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
	households, known := s.households(r, c)
	for i := range rows {
		rows[i].Household = householdName(households, rows[i].Pond.HouseholdID)
	}
	page := PondsPage{Rows: rows, CanEdit: c.Has("manager") || c.Has("officer")}
	if page.CanEdit {
		if page.Form, err = s.pondForm(r, c, households, known); err != nil {
			s.serverError(w, "list canals", err)
			return
		}
	}
	s.render(w, r, status, "ponds", "Ao nuôi", errMsg, notice, page)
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
	pond, msg, status := s.readPondFacts(r, c, Pond{Code: code, Name: name, AreaM2: area})
	if msg != "" {
		s.pondsPage(w, r, c, status, msg)
		return
	}
	if err := s.core.RegisterPond(r.Context(), userCaller(r), code, name, area); err != nil {
		s.logf("register pond: %v", err)
		s.pondsPage(w, r, c, http.StatusBadGateway, "Lõi chưa nhận ao này, thử lại sau.")
		return
	}
	if err := s.store.SavePond(r.Context(), c.Htx, pond); err != nil {
		s.serverError(w, "save pond", err)
		return
	}
	s.redirect(w, r, "/ponds")
}

// readPondFacts reads the facts of spec Q0 from the form into pond and checks them. A message comes back with the
// status to answer when one is wrong; a failed query comes back as status 500 with a generic message.
//
// A form without the hidden field "facts" (one written for 0.1.0) changes only the name and the area: the pond keeps
// its facts, and a new pond starts as intensive with nothing else set. A form without "household_id" (the forms leave
// it out when the core did not answer) keeps the household.
func (s *Server) readPondFacts(r *http.Request, c Claims, pond Pond) (Pond, string, int) {
	ctx := r.Context()
	before, existed, err := s.store.GetPond(ctx, c.Htx, pond.Code)
	if err != nil {
		s.logf("get pond: %v", err)
		return pond, "Hệ thống chưa xử lý được yêu cầu.", http.StatusInternalServerError
	}
	pond.FarmingMode = ModeIntensive
	if existed {
		pond.HouseholdID, pond.HouseholdUserID, pond.CanalCode, pond.FarmingMode, pond.RegNo, pond.VietGAP =
			before.HouseholdID, before.HouseholdUserID, before.CanalCode, before.FarmingMode, before.RegNo, before.VietGAP
	}
	if r.Form.Get("facts") != "1" {
		return pond, "", 0
	}
	pond.FarmingMode = r.Form.Get("farming_mode")
	pond.CanalCode = r.Form.Get("canal_route_code")
	if _, sent := r.Form["household_id"]; sent {
		pond.HouseholdID = r.Form.Get("household_id")
	}
	pond.RegNo = strings.TrimSpace(r.Form.Get("aquaculture_reg_no"))
	pond.VietGAP = r.Form.Get("vietgap_certified") == "on"
	if _, ok := modeLabels[pond.FarmingMode]; !ok {
		return pond, "Hình thức nuôi là thâm canh hoặc quảng canh cải tiến.", http.StatusUnprocessableEntity
	}
	if utf8.RuneCountInString(pond.RegNo) > maxRegNoChars {
		return pond, "Mã đăng ký nuôi tối đa 40 ký tự.", http.StatusUnprocessableEntity
	}
	if pond.CanalCode != "" {
		if !ValidPondCode(pond.CanalCode) {
			return pond, "Tuyến kênh không có trong danh sách.", http.StatusUnprocessableEntity
		}
		_, found, err := s.store.GetCanal(ctx, c.Htx, pond.CanalCode)
		if err != nil {
			s.logf("get canal: %v", err)
			return pond, "Hệ thống chưa xử lý được yêu cầu.", http.StatusInternalServerError
		}
		if !found {
			return pond, "Tuyến kênh không có trong danh sách.", http.StatusUnprocessableEntity
		}
	}
	// A pond that changes canal would take its plans to the new canal without the overlap check: cancel them first.
	if existed && before.CanalCode != pond.CanalCode {
		open, err := s.store.OpenPlans(ctx, c.Htx, pond.Code, vietnamDay(s.cfg.Now()))
		if err != nil {
			s.logf("open plans: %v", err)
			return pond, "Hệ thống chưa xử lý được yêu cầu.", http.StatusInternalServerError
		}
		if open > 0 {
			return pond, "Ao còn lịch thả chưa xong trên tuyến kênh hiện tại. Huỷ các lịch đó trước khi đổi tuyến kênh.", http.StatusConflict
		}
	}
	// The household must be one the caller can read in the core, so a household of another cooperative never gets in.
	if pond.HouseholdID == "" {
		pond.HouseholdUserID = ""
	} else if !(existed && before.HouseholdID == pond.HouseholdID) {
		list, known := s.households(r, c)
		if !known {
			return pond, "Chưa đọc được danh sách nông hộ từ lõi, nên chưa đổi được hộ nuôi. Thử lại sau.", http.StatusBadGateway
		}
		chosen, ok := findHousehold(list, pond.HouseholdID)
		if !ok {
			return pond, "Hộ nuôi không có trong danh sách nông hộ của HTX.", http.StatusUnprocessableEntity
		}
		pond.HouseholdUserID = chosen.KeycloakUserID // the account that will hear the canal's warnings
	}
	return pond, "", 0
}

// SensorView is one sensor of the pond page.
type SensorView struct {
	Label   string
	Unit    string
	Summary Summary
	Latest  string // the newest reading as text, marked when it is old
	Failed  bool
}

// PondPage is the data of the page of one pond.
type PondPage struct {
	Pond        Pond
	Status      WaterStatus
	StatusLabel string
	Sensors     []SensorView
	CanEdit     bool
	Canal       *CanalRoute // nil when the pond has no canal route
	IntakeLabel string
	Household   string
	ModeLabel   string
	Form        PondForm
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
	page := PondPage{Pond: pond, CanEdit: c.Has("manager") || c.Has("officer"), ModeLabel: modeLabels[pond.FarmingMode]}
	if pond.CanalCode != "" {
		canal, found, err := s.store.GetCanal(r.Context(), c.Htx, pond.CanalCode)
		if err != nil {
			s.serverError(w, "get canal", err)
			return
		}
		if found {
			page.Canal, page.IntakeLabel = &canal, intakeLabels[canal.IntakeStatus]
		}
	}
	households, known := s.households(r, c)
	page.Household = householdName(households, pond.HouseholdID)
	if page.CanEdit {
		if page.Form, err = s.pondForm(r, c, households, known); err != nil {
			s.serverError(w, "list canals", err)
			return
		}
	}
	// The four sensors are read at the same time, so a slow core costs one wait, not four.
	type answer struct {
		readings []Reading
		err      error
	}
	answers := make([]answer, len(sensors))
	var wait sync.WaitGroup
	since, now := s.cfg.Now().Add(-readingsWindow), s.cfg.Now()
	for i, sensor := range sensors {
		wait.Add(1)
		go func() {
			defer wait.Done()
			answers[i].readings, answers[i].err = s.core.PondReadings(r.Context(), userCaller(r), code, sensor.Name, since, recentReadings)
		}()
	}
	wait.Wait()
	var latest Latest
	for i, sensor := range sensors {
		view := SensorView{Label: sensor.Label, Unit: sensor.Unit, Summary: Summarize(answers[i].readings)}
		if answers[i].err != nil {
			s.logf("readings of %s: %v", sensor.Name, answers[i].err)
			view.Failed = true
		}
		if view.Summary.Count > 0 {
			newest := &Sample{Value: view.Summary.Latest, At: view.Summary.LatestAt}
			view.Latest = describe(newest, now)
			switch sensor.Name {
			case "dissolved_oxygen":
				latest.DissolvedOxygen = newest
			case "ph":
				latest.PH = newest
			}
		}
		page.Sensors = append(page.Sensors, view)
	}
	page.Status = Assess(latest, now)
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
