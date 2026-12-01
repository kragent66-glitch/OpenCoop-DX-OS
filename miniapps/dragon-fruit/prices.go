// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"strconv"
	"strings"
	"time"
)

// defaultGrades are the grades of spec section 2, by fruit weight.
var defaultGrades = []Grade{
	{Code: "G1", NameVI: "Loại 1", MinWeightG: 450, MaxWeightG: 0, SortOrder: 1},
	{Code: "G2", NameVI: "Loại 2", MinWeightG: 350, MaxWeightG: 449, SortOrder: 2},
	{Code: "G3", NameVI: "Loại 3", MinWeightG: 250, MaxWeightG: 349, SortOrder: 3},
	{Code: "REJECT", NameVI: "Loại bỏ", MinWeightG: 0, MaxWeightG: 249, SortOrder: 4},
}

const maxPriceVND = 10000000 // per kilogram

// PricesPage is the data of the price list of one day.
type PricesPage struct {
	Day     time.Time
	Markets []Market
	Grades  []Grade
	Prices  map[string]int64 // "<market>/<grade>" -> price
}

// PriceOf is the price of a cell as text, or "" when none is published.
func (p PricesPage) PriceOf(market, grade string) string {
	price, ok := p.Prices[market+"/"+grade]
	if !ok {
		return ""
	}
	return vnd(price)
}

// dayOf reads the "day" query (default today), not after tomorrow: a price list is published for today or the next day.
func (s *Server) dayOf(r *http.Request) time.Time {
	if day, ok := parseDay(r.Form.Get("day")); ok && !day.After(s.today().AddDate(0, 0, 1)) {
		return day
	}
	return s.today()
}

func (s *Server) pricesPage(w http.ResponseWriter, r *http.Request, c Claims, day time.Time, status int, errMsg string) {
	ctx := r.Context()
	page := PricesPage{Day: day, Prices: map[string]int64{}}
	var err error
	if page.Markets, err = s.store.ListMarkets(ctx, c.Htx); err != nil {
		s.serverError(w, "list markets", err)
		return
	}
	if page.Grades, err = s.store.ListGrades(ctx, c.Htx); err != nil {
		s.serverError(w, "list grades", err)
		return
	}
	prices, err := s.store.ListPrices(ctx, c.Htx, day)
	if err != nil {
		s.serverError(w, "list prices", err)
		return
	}
	for _, p := range prices {
		page.Prices[p.Market+"/"+p.Grade] = p.PriceVND
	}
	s.render(w, r, status, "prices", "Bảng giá ngày", errMsg, "", page)
}

func (s *Server) listPrices(w http.ResponseWriter, r *http.Request, c Claims) {
	s.pricesPage(w, r, c, s.dayOf(r), http.StatusOK, "")
}

// addDefaultGrades adds the four usual grades; a grade the cooperative already has is kept as it is.
func (s *Server) addDefaultGrades(w http.ResponseWriter, r *http.Request, c Claims) {
	grades, err := s.store.ListGrades(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list grades", err)
		return
	}
	have := map[string]bool{}
	for _, g := range grades {
		have[g.Code] = true
	}
	for _, g := range defaultGrades {
		if !have[g.Code] {
			if err := s.store.SaveGrade(r.Context(), c.Htx, g); err != nil {
				s.serverError(w, "save grade", err)
				return
			}
		}
	}
	s.redirect(w, r, "/manage/prices")
}

// savePrice publishes the price of one grade for one market on one day. Tickets already weighed keep the price they
// copied: changing the list never changes a ticket.
func (s *Server) savePrice(w http.ResponseWriter, r *http.Request, c Claims) {
	ctx := r.Context()
	day, dayOK := parseDay(r.Form.Get("price_date"))
	price, priceErr := strconv.ParseInt(strings.TrimSpace(r.Form.Get("price_vnd")), 10, 64)
	market, grade := r.Form.Get("market_code"), r.Form.Get("grade_code")
	if !dayOK || day.After(s.today().AddDate(0, 0, 1)) {
		s.pricesPage(w, r, c, s.today(), http.StatusUnprocessableEntity, "Ngày công bố giá là hôm nay, ngày mai hoặc một ngày đã qua.")
		return
	}
	markets, err := s.store.ListMarkets(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list markets", err)
		return
	}
	grades, err := s.store.ListGrades(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list grades", err)
		return
	}
	marketOK, gradeOK := false, false
	for _, m := range markets {
		marketOK = marketOK || m.Code == market
	}
	for _, g := range grades {
		gradeOK = gradeOK || g.Code == grade
	}
	switch {
	case !marketOK || !gradeOK:
		s.pricesPage(w, r, c, day, http.StatusUnprocessableEntity, "Chọn thị trường và loại quả có trong danh mục của HTX.")
		return
	case priceErr != nil || price < 0 || price > maxPriceVND:
		s.pricesPage(w, r, c, day, http.StatusUnprocessableEntity, "Giá là số đồng nguyên mỗi kg, từ 0 đến 10.000.000.")
		return
	}
	if err := s.store.SavePrice(ctx, c.Htx, Price{Date: day, Market: market, Grade: grade, PriceVND: price}); err != nil {
		s.serverError(w, "save price", err)
		return
	}
	s.redirect(w, r, "/manage/prices?day="+day.Format(dateLayout))
}
