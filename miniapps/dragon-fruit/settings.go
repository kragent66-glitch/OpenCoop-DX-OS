// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"math"
	"net/http"
	"strconv"
	"strings"
)

// SettingsPage is the data of the cooperative's settings.
type SettingsPage struct {
	Settings Settings
}

func (s *Server) showSettings(w http.ResponseWriter, r *http.Request, c Claims) {
	settings, err := s.store.GetSettings(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "settings", err)
		return
	}
	s.render(w, r, http.StatusOK, "settings", "Cài đặt", "", "", SettingsPage{Settings: settings})
}

// saveSettings sets the shrinkage threshold of packing (spec, section 3.4); only a manager may change it.
func (s *Server) saveSettings(w http.ResponseWriter, r *http.Request, c Claims) {
	pct, err := strconv.ParseFloat(strings.TrimSpace(r.Form.Get("shrinkage_threshold_pct")), 64)
	if err != nil || math.IsNaN(pct) || pct < 0 || pct > 100 {
		settings, _ := s.store.GetSettings(r.Context(), c.Htx)
		s.render(w, r, http.StatusUnprocessableEntity, "settings", "Cài đặt", "Ngưỡng hao hụt là số phần trăm từ 0 đến 100.", "", SettingsPage{Settings: settings})
		return
	}
	if err := s.store.SaveSettings(r.Context(), c.Htx, Settings{ShrinkageThresholdPct: math.Round(pct*100) / 100}); err != nil {
		s.serverError(w, "save settings", err)
		return
	}
	s.redirect(w, r, "/manage/settings")
}
