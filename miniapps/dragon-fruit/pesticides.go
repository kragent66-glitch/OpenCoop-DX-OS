// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	maxPesticideNameChars = 80
	maxIngredientChars    = 120
	maxUnitChars          = 20
	maxPHIDays            = 365
)

// PesticidesPage is the data of the catalogue: one row per product, one column per market. An empty cell is an
// interval nobody declared, which the PHI gate refuses.
type PesticidesPage struct {
	Pesticides []Pesticide
	Markets    []Market
}

func (s *Server) pesticidesPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	pesticides, err := s.store.ListPesticides(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list pesticides", err)
		return
	}
	markets, err := s.store.ListMarkets(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list markets", err)
		return
	}
	s.render(w, r, status, "pesticides", "Thuốc và thời gian cách ly", errMsg, "", PesticidesPage{Pesticides: pesticides, Markets: markets})
}

func (s *Server) listPesticides(w http.ResponseWriter, r *http.Request, c Claims) {
	s.pesticidesPage(w, r, c, http.StatusOK, "")
}

// savePesticide adds a product or changes one (the name names it), with the markets that ban it.
func (s *Server) savePesticide(w http.ResponseWriter, r *http.Request, c Claims) {
	markets, err := s.store.ListMarkets(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list markets", err)
		return
	}
	p := Pesticide{
		Name:             strings.TrimSpace(r.Form.Get("name")),
		ActiveIngredient: strings.TrimSpace(r.Form.Get("active_ingredient")),
		Unit:             strings.TrimSpace(r.Form.Get("unit")),
		Active:           r.Form.Get("active") == "on",
	}
	banned, marketsOK := marketCodes(r, markets)
	switch {
	case p.Name == "" || utf8.RuneCountInString(p.Name) > maxPesticideNameChars:
		s.pesticidesPage(w, r, c, http.StatusUnprocessableEntity, "Tên thuốc gồm 1 đến 80 ký tự.")
		return
	case utf8.RuneCountInString(p.ActiveIngredient) > maxIngredientChars:
		s.pesticidesPage(w, r, c, http.StatusUnprocessableEntity, "Hoạt chất tối đa 120 ký tự.")
		return
	case utf8.RuneCountInString(p.Unit) > maxUnitChars:
		s.pesticidesPage(w, r, c, http.StatusUnprocessableEntity, "Đơn vị tối đa 20 ký tự.")
		return
	case !marketsOK:
		s.pesticidesPage(w, r, c, http.StatusUnprocessableEntity, "Chỉ chọn thị trường có trong danh mục của HTX.")
		return
	}
	p.BannedMarkets = banned
	if err := s.store.SavePesticide(r.Context(), c.Htx, p); err != nil {
		s.serverError(w, "save pesticide", err)
		return
	}
	s.redirect(w, r, "/manage/pesticides")
}

// setPHI declares the pre-harvest interval of one product for one market.
func (s *Server) setPHI(w http.ResponseWriter, r *http.Request, c Claims) {
	pesticides, err := s.store.ListPesticides(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list pesticides", err)
		return
	}
	markets, err := s.store.ListMarkets(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list markets", err)
		return
	}
	id, market := r.PathValue("id"), r.Form.Get("market_code")
	days, daysErr := strconv.Atoi(strings.TrimSpace(r.Form.Get("phi_days")))
	found, known := false, false
	for _, p := range pesticides {
		found = found || p.ID == id
	}
	for _, m := range markets {
		known = known || m.Code == market
	}
	switch {
	case !found:
		http.NotFound(w, r)
		return
	case !known:
		s.pesticidesPage(w, r, c, http.StatusUnprocessableEntity, "Chọn một thị trường có trong danh mục của HTX.")
		return
	case daysErr != nil || days < 0 || days > maxPHIDays:
		s.pesticidesPage(w, r, c, http.StatusUnprocessableEntity, "Thời gian cách ly là số ngày nguyên từ 0 đến 365.")
		return
	}
	if err := s.store.SetPHI(r.Context(), c.Htx, id, market, days); err != nil {
		s.serverError(w, "set phi", err)
		return
	}
	s.redirect(w, r, "/manage/pesticides")
}
