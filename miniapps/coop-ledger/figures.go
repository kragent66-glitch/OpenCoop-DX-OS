// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"regexp"
	"strconv"
	"time"
)

// The quarterly figures the strategy agent reads (app.yaml strategy.figures_read). Only the web's actor token gets in
// (readRoute); the cooperative is the one in X-Dxos-Htx. The quarter is the half-open range [first day, first day of
// the next quarter) in Vietnam time; the keys are the app's own goal keys, the core adds the app id.

var quarterPattern = regexp.MustCompile(`^(\d{4})-Q([1-4])$`)

// quarterRange turns "2026-Q4" into the first day of the quarter and the first day of the next one.
func quarterRange(season string) (from, to time.Time, ok bool) {
	m := quarterPattern.FindStringSubmatch(season)
	if m == nil {
		return time.Time{}, time.Time{}, false
	}
	year, _ := strconv.Atoi(m[1])
	quarter, _ := strconv.Atoi(m[2])
	zone := time.FixedZone("+07", 7*3600)
	from = time.Date(year, time.Month(3*(quarter-1)+1), 1, 0, 0, 0, 0, zone)
	return from, from.AddDate(0, 3, 0), true
}

func (s *Server) readQuarterFigures(w http.ResponseWriter, r *http.Request, c Claims) {
	from, to, ok := quarterRange(r.URL.Query().Get("season"))
	if !ok {
		messageVI(w, http.StatusBadRequest, "Thiếu hoặc sai tham số season (YYYY-Qn)")
		return
	}
	vnd, err := s.store.PurchaseTotal(r.Context(), c.Htx, from, to)
	if err != nil {
		s.serverError(w, "read the quarter figures", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"figures": map[string]any{"member_purchases_vnd": vnd}}) // a nil pointer is null
}
