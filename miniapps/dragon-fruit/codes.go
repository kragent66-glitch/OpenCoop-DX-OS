// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
)

const maxFacilityNameChars = 80

// CodesPage is the data of the page of growing-area codes (PUC) and packing facilities (PHC).
type CodesPage struct {
	Markets    []Market
	Areas      []GrowingArea
	Facilities []Facility
	Today      time.Time
}

func (s *Server) codesPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	ctx := r.Context()
	markets, err := s.store.ListMarkets(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list markets", err)
		return
	}
	areas, err := s.store.ListGrowingAreas(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list growing areas", err)
		return
	}
	facilities, err := s.store.ListFacilities(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list facilities", err)
		return
	}
	s.render(w, r, status, "codes", "Mã vùng trồng và cơ sở đóng gói", errMsg, "",
		CodesPage{Markets: markets, Areas: areas, Facilities: facilities, Today: vietnamDay(s.cfg.Now())})
}

func (s *Server) listCodes(w http.ResponseWriter, r *http.Request, c Claims) {
	s.codesPage(w, r, c, http.StatusOK, "")
}

// saveGrowingArea adds or changes a growing-area code; its certificate, if any, stays.
func (s *Server) saveGrowingArea(w http.ResponseWriter, r *http.Request, c Claims) {
	markets, err := s.store.ListMarkets(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list markets", err)
		return
	}
	area := GrowingArea{Code: strings.TrimSpace(r.Form.Get("code"))}
	from, fromOK := parseDay(r.Form.Get("valid_from"))
	to, toOK := parseDay(r.Form.Get("valid_to"))
	allowed, marketsOK := marketCodes(r, markets)
	switch {
	case !certCodePattern.MatchString(area.Code):
		s.codesPage(w, r, c, http.StatusUnprocessableEntity, `Mã vùng trồng gồm chữ, số, ".", "-" hoặc "_", tối đa 40 ký tự.`)
		return
	case !fromOK || !toOK || to.Before(from):
		s.codesPage(w, r, c, http.StatusUnprocessableEntity, "Hiệu lực cần ngày bắt đầu và ngày hết hạn, ngày hết hạn không trước ngày bắt đầu.")
		return
	case !marketsOK:
		s.codesPage(w, r, c, http.StatusUnprocessableEntity, "Chỉ chọn thị trường có trong danh mục của HTX.")
		return
	}
	area.ValidFrom, area.ValidTo, area.AllowedMarkets = from, to, allowed
	if err := s.store.SaveGrowingArea(r.Context(), c.Htx, area); err != nil {
		s.serverError(w, "save growing area", err)
		return
	}
	s.redirect(w, r, "/manage/codes")
}

// saveFacility adds or changes a packing facility code.
func (s *Server) saveFacility(w http.ResponseWriter, r *http.Request, c Claims) {
	markets, err := s.store.ListMarkets(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list markets", err)
		return
	}
	facility := Facility{Code: strings.TrimSpace(r.Form.Get("code")), Name: strings.TrimSpace(r.Form.Get("name"))}
	to, toOK := parseDay(r.Form.Get("valid_to"))
	allowed, marketsOK := marketCodes(r, markets)
	switch {
	case !certCodePattern.MatchString(facility.Code):
		s.codesPage(w, r, c, http.StatusUnprocessableEntity, `Mã cơ sở đóng gói gồm chữ, số, ".", "-" hoặc "_", tối đa 40 ký tự.`)
		return
	case facility.Name == "" || utf8.RuneCountInString(facility.Name) > maxFacilityNameChars:
		s.codesPage(w, r, c, http.StatusUnprocessableEntity, "Tên cơ sở đóng gói gồm 1 đến 80 ký tự.")
		return
	case !toOK:
		s.codesPage(w, r, c, http.StatusUnprocessableEntity, "Nhập ngày hết hạn của mã cơ sở đóng gói.")
		return
	case !marketsOK:
		s.codesPage(w, r, c, http.StatusUnprocessableEntity, "Chỉ chọn thị trường có trong danh mục của HTX.")
		return
	}
	facility.ValidTo, facility.AllowedMarkets = to, allowed
	if err := s.store.SaveFacility(r.Context(), c.Htx, facility); err != nil {
		s.serverError(w, "save facility", err)
		return
	}
	s.redirect(w, r, "/manage/codes")
}
