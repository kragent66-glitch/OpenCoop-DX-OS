// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxColdRoomNameChars = 80
	freshFor             = 60 * time.Minute // a reading older than this says nothing about the room now
	defaultMinTempC      = 5.0              // spec section 4: a dragon fruit cold room is kept at 5 to 8 °C
	defaultMaxTempC      = 8.0
)

// ColdStatus is how a cold room looks from its newest temperature.
type ColdStatus string

const (
	ColdOK      ColdStatus = "ok"
	ColdAlert   ColdStatus = "alert"   // a current temperature outside the room's range
	ColdStale   ColdStatus = "stale"   // readings exist but none is current
	ColdUnknown ColdStatus = "unknown" // no reading yet
)

var coldStatusLabels = map[ColdStatus]string{ColdOK: "Trong ngưỡng", ColdAlert: "Ngoài ngưỡng", ColdStale: "Số đo cũ", ColdUnknown: "Chưa có số đo"}

// AssessCold judges the newest temperature, only when it is current: outside [min, max] is an alert.
func AssessCold(room ColdRoom, temp *Sample, now time.Time) ColdStatus {
	switch {
	case temp == nil:
		return ColdUnknown
	case now.Sub(temp.At) > freshFor:
		return ColdStale
	case temp.Value < room.MinTempC || temp.Value > room.MaxTempC:
		return ColdAlert
	default:
		return ColdOK
	}
}

// ColdRow is one line of the cold room list.
type ColdRow struct {
	Room        ColdRoom
	Status      ColdStatus
	StatusLabel string
	Temperature string
	Humidity    string
}

// describeSample is the text of one reading in a table cell.
func describeSample(s *Sample, unit string, now time.Time) string {
	switch {
	case s == nil:
		return "Chưa có số đo"
	case now.Sub(s.At) > freshFor:
		return "Số đo cũ: " + number(s.Value) + " " + unit
	default:
		return number(s.Value) + " " + unit
	}
}

// coldRows joins the rooms with their newest readings; the core being down is not fatal (the rows come without readings).
func (s *Server) coldRows(r *http.Request, c Claims, who Caller) ([]ColdRow, bool, error) {
	rooms, err := s.store.ListColdRooms(r.Context(), c.Htx)
	if err != nil {
		return nil, false, err
	}
	latest, coreErr := s.core.LatestColdRooms(r.Context(), who)
	if coreErr != nil {
		s.logf("latest cold room readings: %v", coreErr)
	}
	now := s.cfg.Now()
	rows := make([]ColdRow, 0, len(rooms))
	for _, room := range rooms {
		l := latest[room.Code]
		row := ColdRow{Room: room, Status: AssessCold(room, l.Temperature, now),
			Temperature: describeSample(l.Temperature, "°C", now), Humidity: describeSample(l.Humidity, "%", now)}
		row.StatusLabel = coldStatusLabels[row.Status]
		rows = append(rows, row)
	}
	return rows, coreErr == nil, nil
}

// ColdRoomsPage is the data of the cold room list.
type ColdRoomsPage struct {
	Rows []ColdRow
}

func (s *Server) coldRoomsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	rows, coreOK, err := s.coldRows(r, c, userCaller(r))
	if err != nil {
		s.serverError(w, "list cold rooms", err)
		return
	}
	notice := ""
	if !coreOK {
		notice = "Chưa lấy được số đo từ lõi, nên chưa đánh giá được nhiệt độ kho."
	}
	s.render(w, r, status, "coldrooms", "Kho lạnh", errMsg, notice, ColdRoomsPage{Rows: rows})
}

func (s *Server) listColdRooms(w http.ResponseWriter, r *http.Request, c Claims) {
	s.coldRoomsPage(w, r, c, http.StatusOK, "")
}

// saveColdRoom adds or changes a cold room: the core first, so its sensors can publish, then the table.
func (s *Server) saveColdRoom(w http.ResponseWriter, r *http.Request, c Claims) {
	room := ColdRoom{Code: strings.TrimSpace(r.Form.Get("code")), Name: strings.TrimSpace(r.Form.Get("name"))}
	low, lowErr := strconv.ParseFloat(strings.TrimSpace(r.Form.Get("min_temp_c")), 64)
	high, highErr := strconv.ParseFloat(strings.TrimSpace(r.Form.Get("max_temp_c")), 64)
	switch {
	case !ValidCode(room.Code):
		s.coldRoomsPage(w, r, c, http.StatusUnprocessableEntity, `Mã kho gồm chữ, số, "-" hoặc "_", tối đa 40 ký tự.`)
		return
	case room.Name == "" || utf8.RuneCountInString(room.Name) > maxColdRoomNameChars:
		s.coldRoomsPage(w, r, c, http.StatusUnprocessableEntity, "Tên kho gồm 1 đến 80 ký tự.")
		return
	case lowErr != nil || highErr != nil || math.IsNaN(low) || math.IsNaN(high) || low >= high || low < -30 || high > 50:
		s.coldRoomsPage(w, r, c, http.StatusUnprocessableEntity, "Ngưỡng nhiệt độ từ -30 đến 50 °C, ngưỡng dưới nhỏ hơn ngưỡng trên.")
		return
	}
	room.MinTempC, room.MaxTempC = low, high
	if err := s.core.RegisterColdRoom(r.Context(), userCaller(r), room.Code, room.Name); err != nil {
		s.logf("register cold room: %v", err)
		s.coldRoomsPage(w, r, c, http.StatusBadGateway, "Lõi chưa nhận kho này, thử lại sau.")
		return
	}
	if err := s.store.SaveColdRoom(r.Context(), c.Htx, room); err != nil {
		s.serverError(w, "save cold room", err)
		return
	}
	s.redirect(w, r, "/manage/cold-rooms")
}

func (s *Server) deactivateColdRoom(w http.ResponseWriter, r *http.Request, c Claims) {
	code := r.PathValue("code")
	if !ValidCode(code) {
		http.NotFound(w, r)
		return
	}
	if _, found, err := s.store.GetColdRoom(r.Context(), c.Htx, code); err != nil {
		s.serverError(w, "get cold room", err)
		return
	} else if !found {
		http.NotFound(w, r)
		return
	}
	if err := s.core.RetireColdRoom(r.Context(), userCaller(r), code); err != nil {
		s.logf("retire cold room: %v", err)
		s.coldRoomsPage(w, r, c, http.StatusBadGateway, "Lõi chưa ngừng được kho này, thử lại sau.")
		return
	}
	if err := s.store.DeactivateColdRoom(r.Context(), c.Htx, code); err != nil {
		s.serverError(w, "deactivate cold room", err)
		return
	}
	s.redirect(w, r, "/manage/cold-rooms")
}

// TempRange is the temperatures a cold room recorded over a period, for the public page.
type TempRange struct {
	Count    int
	Min, Max float64
}

// rangeOf reduces readings to their count, lowest and highest value.
func rangeOf(readings []Reading) TempRange {
	if len(readings) == 0 {
		return TempRange{}
	}
	out := TempRange{Count: len(readings), Min: readings[0].Value, Max: readings[0].Value}
	for _, r := range readings {
		out.Min, out.Max = min(out.Min, r.Value), max(out.Max, r.Value)
	}
	return out
}
