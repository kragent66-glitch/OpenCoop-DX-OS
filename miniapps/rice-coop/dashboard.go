// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"fmt"
	"net/http"
)

// card is one dashboard card (docs/miniapps.md, "Bảng số liệu của plugin").
type card struct {
	Label  string `json:"label_vi"`
	Value  any    `json:"value"`
	Unit   string `json:"unit,omitempty"`
	Status string `json:"status"`
	Href   string `json:"href"`
}

// Overview is the numbers of the dashboard: active plots, AWD plots and how many have a reading in the last 7 days, stages due
// in the next 7 days, kg harvested in the open seasons.
type Overview struct{ Plots, AWDPlots, AWDRead, StagesDue, KgOpen int }

// dashboard answers the four cards of the overview. The answer is the same for every viewer of the cooperative (the web caches it).
func (s *Server) dashboard(w http.ResponseWriter, r *http.Request, c Claims) {
	o, err := s.store.Overview(r.Context(), c.Htx, s.today())
	if err != nil {
		s.serverError(w, "overview", err)
		return
	}
	awd := card{Label: "Thửa AWD có số đo trong 7 ngày", Value: fmt.Sprintf("%d/%d", o.AWDRead, o.AWDPlots), Status: "ok", Href: "/water"}
	if o.AWDRead < o.AWDPlots {
		awd.Status = "warn"
	}
	due := card{Label: "Mốc thời vụ trong 7 ngày", Value: o.StagesDue, Unit: "mốc", Status: "ok", Href: "/seasons"}
	if o.StagesDue > 0 {
		due.Status = "warn"
	}
	writeJSON(w, http.StatusOK, map[string]any{"cards": []card{
		{Label: "Thửa đang hoạt động", Value: o.Plots, Unit: "thửa", Status: "ok", Href: "/plots"},
		awd,
		due,
		{Label: "Kg thu của vụ đang mở", Value: o.KgOpen, Unit: "kg", Status: "ok", Href: "/lots"},
	}})
}
