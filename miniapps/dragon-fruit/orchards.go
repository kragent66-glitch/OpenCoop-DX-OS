// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxOrchardNameChars = 80
	maxAreaM2           = 10000000
	maxPillars          = 100000
	lightingShown       = 50
)

// OrchardRow is one line of the orchard list.
type OrchardRow struct {
	Orchard   Orchard
	Household string // the household's name, its id when the core did not answer, or ""
}

// OrchardsPage is the data of the orchard list.
type OrchardsPage struct {
	Rows       []OrchardRow
	Areas      []GrowingArea
	Households []Household
	CanEdit    bool
	ThisYear   int
}

// householdNames reads the households for an office user; a core that does not answer is not fatal.
func (s *Server) householdNames(r *http.Request, c Claims) ([]Household, map[string]string, bool) {
	if !c.Office() {
		return nil, nil, true
	}
	role := "officer"
	if c.Has("manager") {
		role = "manager"
	}
	households, err := s.core.Households(r.Context(), userCaller(r), role)
	if err != nil {
		s.logf("households: %v", err)
		return nil, nil, false
	}
	names := make(map[string]string, len(households))
	for _, h := range households {
		names[h.ID] = h.Name
	}
	return households, names, true
}

func (s *Server) orchardsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	ctx := r.Context()
	orchards, err := s.store.ListOrchards(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list orchards", err)
		return
	}
	page := OrchardsPage{CanEdit: c.Office(), ThisYear: vietnamDay(s.cfg.Now()).Year()}
	notice := ""
	if page.CanEdit {
		if page.Areas, err = s.store.ListGrowingAreas(ctx, c.Htx); err != nil {
			s.serverError(w, "list growing areas", err)
			return
		}
		var names map[string]string
		var ok bool
		page.Households, names, ok = s.householdNames(r, c)
		if !ok {
			notice = "Chưa lấy được danh sách hộ từ lõi, nên vườn chỉ hiện mã hộ."
		}
		for _, o := range orchards {
			row := OrchardRow{Orchard: o, Household: o.HouseholdID}
			if name, found := names[o.HouseholdID]; found {
				row.Household = name
			}
			page.Rows = append(page.Rows, row)
		}
	} else {
		for _, o := range orchards {
			page.Rows = append(page.Rows, OrchardRow{Orchard: o}) // a farmer sees the orchards, not whose they are
		}
	}
	s.render(w, r, status, "orchards", "Vườn thanh long", errMsg, notice, page)
}

func (s *Server) listOrchards(w http.ResponseWriter, r *http.Request, c Claims) {
	s.orchardsPage(w, r, c, http.StatusOK, "")
}

// saveOrchard adds an orchard or changes one (the code names it).
func (s *Server) saveOrchard(w http.ResponseWriter, r *http.Request, c Claims) {
	ctx := r.Context()
	o := Orchard{
		Code:        strings.TrimSpace(r.Form.Get("code")),
		Name:        strings.TrimSpace(r.Form.Get("name")),
		HouseholdID: strings.TrimSpace(r.Form.Get("household_id")),
		Variety:     r.Form.Get("variety"),
	}
	area, areaErr := strconv.Atoi(strings.TrimSpace(r.Form.Get("area_m2")))
	pillars, pillarsErr := strconv.Atoi(strings.TrimSpace(r.Form.Get("pillar_count")))
	year, yearErr := strconv.Atoi(strings.TrimSpace(r.Form.Get("planted_year")))
	thisYear := vietnamDay(s.cfg.Now()).Year()
	problem := ""
	switch {
	case !ValidCode(o.Code):
		problem = `Mã vườn gồm chữ, số, "-" hoặc "_", bắt đầu bằng chữ hoặc số, tối đa 40 ký tự.`
	case o.Name == "" || utf8.RuneCountInString(o.Name) > maxOrchardNameChars:
		problem = "Tên vườn gồm 1 đến 80 ký tự."
	case areaErr != nil || area < 0 || area > maxAreaM2:
		problem = "Diện tích là số nguyên mét vuông, từ 0 trở lên."
	case pillarsErr != nil || pillars < 1 || pillars > maxPillars:
		problem = "Số trụ là số nguyên từ 1 đến 100000."
	case varietyLabels[o.Variety] == "":
		problem = "Chọn giống: ruột trắng, ruột đỏ hoặc vỏ vàng."
	case yearErr != nil || year < 1950 || year > thisYear:
		problem = "Năm trồng là năm có thật, không sau năm nay."
	case len(o.HouseholdID) > 64:
		problem = "Mã hộ quá dài."
	}
	if problem == "" {
		if puc := r.Form.Get("puc_code"); puc != "" {
			area, found, err := s.store.GetGrowingArea(ctx, c.Htx, puc)
			if err != nil {
				s.serverError(w, "get growing area", err)
				return
			}
			if !found {
				problem = "Chọn một mã vùng trồng có trong danh mục của HTX."
			}
			o.PUCID = area.ID
		}
	}
	if problem != "" {
		s.orchardsPage(w, r, c, http.StatusUnprocessableEntity, problem)
		return
	}
	o.AreaM2, o.PillarCount, o.PlantedYear = area, pillars, year
	if err := s.store.SaveOrchard(ctx, c.Htx, o); err != nil {
		s.serverError(w, "save orchard", err)
		return
	}
	s.redirect(w, r, "/field/orchards/"+o.Code)
}

func (s *Server) deactivateOrchard(w http.ResponseWriter, r *http.Request, c Claims) {
	orchard, ok := s.findOrchard(w, r, c)
	if !ok {
		return
	}
	if err := s.store.DeactivateOrchard(r.Context(), c.Htx, orchard.Code); err != nil {
		s.serverError(w, "deactivate orchard", err)
		return
	}
	s.redirect(w, r, "/field/orchards")
}

// findOrchard reads the orchard named in the path; it answers 404 itself when there is none.
func (s *Server) findOrchard(w http.ResponseWriter, r *http.Request, c Claims) (Orchard, bool) {
	code := r.PathValue("code")
	if !ValidCode(code) {
		http.NotFound(w, r)
		return Orchard{}, false
	}
	orchard, found, err := s.store.GetOrchard(r.Context(), c.Htx, code)
	if err != nil {
		s.serverError(w, "get orchard", err)
		return Orchard{}, false
	}
	if !found {
		http.NotFound(w, r)
		return Orchard{}, false
	}
	return orchard, true
}

// OrchardPage is the data of the page of one orchard: its cycles and its lighting.
type OrchardPage struct {
	Orchard     Orchard
	Cycles      []Cycle
	Lighting    []LightingLog
	CanEdit     bool
	Today       string
	LightingKWh float64
	LightingVND int64
	AdvancedVND int64
}

func (s *Server) orchardPage(w http.ResponseWriter, r *http.Request, c Claims, orchard Orchard, status int, errMsg, notice string) {
	ctx := r.Context()
	cycles, err := s.store.ListCycles(ctx, c.Htx, orchard.ID)
	if err != nil {
		s.serverError(w, "list cycles", err)
		return
	}
	lighting, err := s.store.ListLighting(ctx, c.Htx, orchard.ID, lightingShown)
	if err != nil {
		s.serverError(w, "list lighting", err)
		return
	}
	page := OrchardPage{Orchard: orchard, Cycles: cycles, Lighting: lighting, CanEdit: c.Office(), Today: vietnamDay(s.cfg.Now()).Format(dateLayout)}
	for _, l := range lighting {
		page.LightingKWh += l.KWh
		page.LightingVND += l.CostVND
		if l.AdvancedByHTX {
			page.AdvancedVND += l.CostVND
		}
	}
	s.render(w, r, status, "orchard", "Vườn "+orchard.Name, errMsg, notice, page)
}

func (s *Server) showOrchard(w http.ResponseWriter, r *http.Request, c Claims) {
	orchard, ok := s.findOrchard(w, r, c)
	if !ok {
		return
	}
	s.orchardPage(w, r, c, orchard, http.StatusOK, "", "")
}

// today is the Vietnam calendar date now.
func (s *Server) today() time.Time { return vietnamDay(s.cfg.Now()) }
