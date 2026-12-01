// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"math"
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

// dashboard answers the cards of the overview. The core caches the answer for every viewer of the same cooperative and
// role, so no card depends on the person.
func (s *Server) dashboard(w http.ResponseWriter, r *http.Request, c Claims) {
	totals, err := s.store.Totals(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "orchard totals", err)
		return
	}
	cards := []card{
		{Label: "Vườn đang canh tác", Value: totals.Orchards, Unit: "vườn", Status: "ok", Href: "/field/orchards"},
		{Label: "Tổng số trụ", Value: totals.Pillars, Unit: "trụ", Status: "ok", Href: "/field/orchards"},
		{Label: "Đợt hoa chưa đóng", Value: totals.OpenCycles, Unit: "đợt", Status: "ok", Href: "/field/orchards"},
	}
	tickets, kg, err := s.store.IntakeTotals(r.Context(), c.Htx, s.today())
	if err != nil {
		s.serverError(w, "intake totals", err)
		return
	}
	cards = append(cards,
		card{Label: "Thu mua hôm nay", Value: math.Round(kg*10) / 10, Unit: "kg", Status: "ok", Href: "/intake/tickets"},
		card{Label: "Phiếu cân hôm nay", Value: tickets, Unit: "phiếu", Status: "ok", Href: "/intake/tickets"})
	rows, coreOK, err := s.coldRows(r, c, userCaller(r))
	if err != nil {
		s.serverError(w, "cold rooms", err)
		return
	}
	if len(rows) > 0 {
		alerts := 0
		for _, row := range rows {
			if row.Room.Active && row.Status == ColdAlert {
				alerts++
			}
		}
		coldCard := card{Label: "Kho lạnh ngoài ngưỡng", Value: alerts, Unit: "kho", Status: "ok", Href: "/manage/cold-rooms"}
		if alerts > 0 {
			coldCard.Status = "alert"
		}
		if !coreOK {
			coldCard.Value, coldCard.Unit, coldCard.Status = "chưa rõ", "", "warn" // the core did not answer
		}
		cards = append(cards, coldCard)
	}
	if stuck, err := s.store.StuckEvents(r.Context(), c.Htx); err != nil {
		s.serverError(w, "stuck events", err)
		return
	} else if stuck > 0 {
		cards = append(cards, card{Label: "Sự kiện lõi chưa nhận", Value: stuck, Unit: "sự kiện", Status: "warn", Href: "/intake/tickets"})
	}
	writeJSON(w, http.StatusOK, map[string]any{"cards": cards})
}
