// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
)

// The internal reads other plugins make through the core (app.yaml reads.provide). Only the web's actor token gets in
// (readRoute), the cooperative is the one in X-Dxos-Htx, and the money is what the plugin stored when it wrote the row:
// the ticket's price is the one chosen at the weighing, never today's price list. No names or phone numbers: the
// household is the core's id.

// readID reads a UUID query parameter; a missing or malformed one is answered 400.
func readID(w http.ResponseWriter, r *http.Request, name string) (string, bool) {
	id := r.URL.Query().Get(name)
	if !uuidPattern.MatchString(id) {
		messageVI(w, http.StatusBadRequest, "Thiếu hoặc sai tham số "+name)
		return "", false
	}
	return id, true
}

func (s *Server) readTicketAmount(w http.ResponseWriter, r *http.Request, c Claims) {
	id, ok := readID(w, r, "ticket_id")
	if !ok {
		return
	}
	t, found, err := s.store.GetTicket(r.Context(), c.Htx, id)
	if err != nil {
		s.serverError(w, "read the ticket amount", err)
		return
	}
	if !found {
		messageVI(w, http.StatusNotFound, "Không có phiếu cân này")
		return
	}
	status := "CONFIRMED"
	if t.Voided {
		status = "VOID"
	}
	writeJSON(w, http.StatusOK, map[string]any{"ticket_id": t.ID, "household_id": t.HouseholdID, "status": status,
		"harvested_on": t.HarvestedOn.Format(dateLayout), "weight_kg": t.WeightKg, "unit_price_vnd": t.UnitPriceVND,
		"amount_vnd": t.AmountVND, "market_code": t.Market, "grade_code": t.Grade})
}

func (s *Server) readLightingCost(w http.ResponseWriter, r *http.Request, c Claims) {
	id, ok := readID(w, r, "lighting_id")
	if !ok {
		return
	}
	l, found, err := s.store.GetLighting(r.Context(), c.Htx, id)
	if err != nil {
		s.serverError(w, "read the lighting cost", err)
		return
	}
	if !found {
		messageVI(w, http.StatusNotFound, "Không có nhật ký chong đèn này")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"lighting_id": l.ID, "household_id": l.HouseholdID, "started_on": l.StartedOn.Format(dateLayout),
		"kwh_consumed": l.KWh, "cost_vnd": l.CostVND, "advanced_by_htx": l.AdvancedByHTX})
}
