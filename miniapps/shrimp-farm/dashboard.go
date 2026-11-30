// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"math"
	"net/http"
	"time"
)

// card is one dashboard card (docs/miniapps.md, "Bảng số liệu của plugin").
type card struct {
	Label  string `json:"label_vi"`
	Value  any    `json:"value"`
	Unit   string `json:"unit,omitempty"`
	Status string `json:"status"`
	Href   string `json:"href"`
}

// dashboard answers the cards of the overview: active ponds, ponds needing attention, this month's harvest.
func (s *Server) dashboard(w http.ResponseWriter, r *http.Request, c Claims) {
	rows, coreOK, err := s.pondRows(r, c)
	if err != nil {
		s.serverError(w, "list ponds", err)
		return
	}
	active, attention, worst := 0, 0, StatusOK
	for _, row := range rows {
		if !row.Pond.Active {
			continue
		}
		active++
		// Only a current reading is judged (Assess), so an alert here is a fresh one; stale and missing readings do not count.
		if row.Status == StatusAlert || row.Status == StatusWarn {
			attention++
		}
		if row.Status == StatusAlert || (row.Status == StatusWarn && worst == StatusOK) {
			worst = row.Status
		}
	}
	today := vietnamDay(s.cfg.Now())
	monthStart := time.Date(today.Year(), today.Month(), 1, 0, 0, 0, 0, time.UTC)
	lots, kg, err := s.store.HarvestTotals(r.Context(), c.Htx, monthStart, monthStart.AddDate(0, 1, 0))
	if err != nil {
		s.serverError(w, "harvest totals", err)
		return
	}
	attentionCard := card{Label: "Ao cần chú ý", Value: attention, Unit: "ao", Status: string(worst), Href: "/ponds"}
	if !coreOK {
		attentionCard.Value, attentionCard.Unit, attentionCard.Status = "chưa rõ", "", string(StatusWarn) // the core did not answer
	}
	writeJSON(w, http.StatusOK, map[string]any{"cards": []card{
		{Label: "Ao đang nuôi", Value: active, Unit: "ao", Status: "ok", Href: "/ponds"},
		attentionCard,
		{Label: "Thu hoạch tháng này", Value: math.Round(kg*10) / 10, Unit: "kg", Status: "ok", Href: "/harvests"},
		{Label: "Lô tháng này", Value: lots, Unit: "lô", Status: "ok", Href: "/harvests"},
	}})
}
