// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"strings"
	"unicode/utf8"
)

// defaultMarkets is the catalogue a new cooperative starts from (spec, section 2): the domestic market asks for no
// code, every export market asks for both a growing-area code and a packing facility code.
var defaultMarkets = []Market{
	{Code: "VN", NameVI: "Nội địa", Active: true},
	{Code: "CN", NameVI: "Trung Quốc", RequiresPUC: true, RequiresPHC: true, Active: true},
	{Code: "EU", NameVI: "Liên minh châu Âu", RequiresPUC: true, RequiresPHC: true, Active: true},
	{Code: "US", NameVI: "Hoa Kỳ", RequiresPUC: true, RequiresPHC: true, Active: true},
	{Code: "JP", NameVI: "Nhật Bản", RequiresPUC: true, RequiresPHC: true, Active: true},
	{Code: "KR", NameVI: "Hàn Quốc", RequiresPUC: true, RequiresPHC: true, Active: true},
}

const maxMarketNameChars = 60

// MarketsPage is the data of the market catalogue.
type MarketsPage struct {
	Markets []Market
}

func (s *Server) marketsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	markets, err := s.store.ListMarkets(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list markets", err)
		return
	}
	s.render(w, r, status, "markets", "Thị trường", errMsg, "", MarketsPage{Markets: markets})
}

func (s *Server) listMarkets(w http.ResponseWriter, r *http.Request, c Claims) {
	s.marketsPage(w, r, c, http.StatusOK, "")
}

// saveMarket adds a market or changes one (the code names it).
func (s *Server) saveMarket(w http.ResponseWriter, r *http.Request, c Claims) {
	m := Market{
		Code:        strings.ToUpper(strings.TrimSpace(r.Form.Get("code"))),
		NameVI:      strings.TrimSpace(r.Form.Get("name_vi")),
		RequiresPUC: r.Form.Get("requires_puc") == "on",
		RequiresPHC: r.Form.Get("requires_phc") == "on",
		Active:      r.Form.Get("active") == "on",
	}
	switch {
	case !marketPattern.MatchString(m.Code):
		s.marketsPage(w, r, c, http.StatusUnprocessableEntity, "Mã thị trường gồm đúng 2 chữ cái in hoa, ví dụ VN, CN, EU.")
		return
	case m.NameVI == "" || utf8.RuneCountInString(m.NameVI) > maxMarketNameChars:
		s.marketsPage(w, r, c, http.StatusUnprocessableEntity, "Tên thị trường gồm 1 đến 60 ký tự.")
		return
	}
	if err := s.store.SaveMarket(r.Context(), c.Htx, m); err != nil {
		s.serverError(w, "save market", err)
		return
	}
	s.redirect(w, r, "/manage/markets")
}

// addDefaultMarkets fills the catalogue with the six usual markets; a market the cooperative already has is kept as it is.
func (s *Server) addDefaultMarkets(w http.ResponseWriter, r *http.Request, c Claims) {
	markets, err := s.store.ListMarkets(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list markets", err)
		return
	}
	have := map[string]bool{}
	for _, m := range markets {
		have[m.Code] = true
	}
	for _, m := range defaultMarkets {
		if have[m.Code] {
			continue
		}
		if err := s.store.SaveMarket(r.Context(), c.Htx, m); err != nil {
			s.serverError(w, "save market", err)
			return
		}
	}
	s.redirect(w, r, "/manage/markets")
}

// marketCodes reads the checked markets of a form (several "markets" fields) and keeps only codes the cooperative
// has; the answer is sorted as the catalogue is. ok is false when a field is not a market of the cooperative.
func marketCodes(r *http.Request, markets []Market) ([]string, bool) {
	known := map[string]bool{}
	for _, m := range markets {
		known[m.Code] = true
	}
	chosen := map[string]bool{}
	for _, code := range r.Form["markets"] {
		if !known[code] {
			return nil, false
		}
		chosen[code] = true
	}
	out := []string{}
	for _, m := range markets {
		if chosen[m.Code] {
			out = append(out, m.Code)
		}
	}
	return out, true
}
