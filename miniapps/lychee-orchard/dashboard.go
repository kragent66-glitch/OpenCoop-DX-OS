// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import "net/http"

// card is one dashboard card (docs/miniapps.md, "Bảng số liệu của plugin").
type card struct {
	Label  string `json:"label_vi"`
	Value  any    `json:"value"`
	Unit   string `json:"unit,omitempty"`
	Status string `json:"status"`
	Href   string `json:"href"`
}

// dashboard answers the four cards of the overview: active blocks, blocks in their PHI period today, kg harvested in 30 days,
// open export batches.
func (s *Server) dashboard(w http.ResponseWriter, r *http.Request, c Claims) {
	o, err := s.store.Overview(r.Context(), c.Htx, s.today())
	if err != nil {
		s.serverError(w, "overview", err)
		return
	}
	inPhi := card{Label: "Khối còn cách ly hôm nay", Value: o.BlocksInPhi, Unit: "khối", Status: "ok", Href: "/blocks"}
	if o.BlocksInPhi > 0 {
		inPhi.Status = "warn" // not an alarm: the lock is doing its job, the card says where it is closed
	}
	writeJSON(w, http.StatusOK, map[string]any{"cards": []card{
		{Label: "Khối đang hoạt động", Value: o.ActiveBlocks, Unit: "khối", Status: "ok", Href: "/blocks"},
		inPhi,
		{Label: "Kg thu 30 ngày qua", Value: o.Kg30Days, Unit: "kg", Status: "ok", Href: "/lots"},
		{Label: "Lô xuất khẩu đang mở", Value: o.OpenBatches, Unit: "lô", Status: "ok", Href: "/batches"},
	}})
}
