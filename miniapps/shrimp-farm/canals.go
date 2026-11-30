// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"strings"
	"unicode/utf8"
)

// Canal routes (spec 2026-11-30, Q0): the canals that feed the ponds. The manager and the officer keep the list and
// set whether a canal may be used to take water; a pond names its canal on the pond page.

const (
	maxCanalNameChars = 80
	maxTideZoneChars  = 80
)

var (
	intakeStates = []Option{{IntakeOpen, "Mở, lấy nước bình thường"}, {IntakeAdvisory, "Khuyến cáo, hạn chế lấy nước"}, {IntakeBlocked, "Chặn, có dịch trên tuyến"}}
	intakeLabels = map[string]string{IntakeOpen: "Mở", IntakeAdvisory: "Khuyến cáo", IntakeBlocked: "Chặn do dịch"}
)

// CanalRow is one line of the canal list.
type CanalRow struct {
	Canal       CanalRoute
	IntakeLabel string
	Ponds       []string // the codes of the ponds on this canal
}

// CanalsPage is the data of the canal list.
type CanalsPage struct {
	Rows       []CanalRow
	States     []Option
	Advisories []AdvisoryRow
}

// AdvisoryRow is one recent advisory.
type AdvisoryRow struct {
	Advisory    Advisory
	IntakeLabel string
}

func (s *Server) canalsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	canals, err := s.store.ListCanals(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list canals", err)
		return
	}
	ponds, err := s.store.ListPonds(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list ponds", err)
		return
	}
	page := CanalsPage{States: intakeStates}
	advisories, err := s.store.ListAdvisories(r.Context(), c.Htx, advisoriesShown)
	if err != nil {
		s.serverError(w, "list advisories", err)
		return
	}
	for _, a := range advisories {
		page.Advisories = append(page.Advisories, AdvisoryRow{Advisory: a, IntakeLabel: intakeLabels[a.IntakeStatus]})
	}
	for _, canal := range canals {
		row := CanalRow{Canal: canal, IntakeLabel: intakeLabels[canal.IntakeStatus]}
		for _, p := range ponds {
			if p.CanalCode == canal.Code && p.Active {
				row.Ponds = append(row.Ponds, p.Code)
			}
		}
		page.Rows = append(page.Rows, row)
	}
	s.render(w, r, status, "canals", "Tuyến kênh", errMsg, "", page)
}

func (s *Server) listCanals(w http.ResponseWriter, r *http.Request, c Claims) {
	s.canalsPage(w, r, c, http.StatusOK, "")
}

// saveCanal adds a canal route or changes one (the code names it).
func (s *Server) saveCanal(w http.ResponseWriter, r *http.Request, c Claims) {
	canal := CanalRoute{
		Code:         r.Form.Get("code"),
		Name:         strings.TrimSpace(r.Form.Get("name")),
		TideZone:     strings.TrimSpace(r.Form.Get("tide_zone")),
		IntakeStatus: r.Form.Get("water_intake_status"),
	}
	switch {
	case !ValidPondCode(canal.Code): // the same rule as a pond code
		s.canalsPage(w, r, c, http.StatusUnprocessableEntity, `Mã tuyến kênh gồm chữ, số, "-" hoặc "_", bắt đầu bằng chữ hoặc số, tối đa 40 ký tự.`)
		return
	case canal.Name == "" || utf8.RuneCountInString(canal.Name) > maxCanalNameChars:
		s.canalsPage(w, r, c, http.StatusUnprocessableEntity, "Tên tuyến kênh gồm 1 đến 80 ký tự.")
		return
	case utf8.RuneCountInString(canal.TideZone) > maxTideZoneChars:
		s.canalsPage(w, r, c, http.StatusUnprocessableEntity, "Vùng triều tối đa 80 ký tự.")
		return
	}
	if _, ok := intakeLabels[canal.IntakeStatus]; !ok {
		s.canalsPage(w, r, c, http.StatusUnprocessableEntity, "Chọn tình trạng lấy nước của tuyến kênh.")
		return
	}
	if err := s.store.SaveCanal(r.Context(), c.Htx, canal); err != nil {
		s.serverError(w, "save canal", err)
		return
	}
	s.redirect(w, r, "/canals")
}
