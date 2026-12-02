// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"time"
)

// The reads coop-finance serves to other apps through the core (spec 2026-12-02, section 5). The relay of the core calls them with
// the cooperative in X-Dxos-Htx, so every query is of that cooperative and nothing else. Answers hold codes and amounts, no names.
//
// Interest in loan-balance (spec section 14) is simple and daily: for each delivery, amount x interest_bp_per_year / 10000 x real
// days / 365, rounded down to the dong for every part. A delivery runs from the day its member confirmed it to the day a repayment
// paid it, or to as_of for what is left; a principal repayment pays the oldest delivery first; an electricity advance carries no
// interest; interest is paid only by a settlement offset (interest, then principal, then advances).

func notFoundJSON(w http.ResponseWriter) {
	writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
}

func badQuery(w http.ResponseWriter, message string) {
	writeJSON(w, http.StatusBadRequest, map[string]string{"error": message})
}

func (s *Server) readLoanBalance(w http.ResponseWriter, r *http.Request, c Claims) {
	household, season := r.URL.Query().Get("household_id"), r.URL.Query().Get("season_code")
	asOf := vietnamDay(s.cfg.Now())
	if raw := r.URL.Query().Get("as_of"); raw != "" {
		parsed, ok := parseDay(raw)
		if !ok {
			badQuery(w, "as_of is a date YYYY-MM-DD")
			return
		}
		asOf = parsed
	}
	if household == "" || len(household) > 128 || !seasonPattern.MatchString(season) {
		badQuery(w, "household_id and season_code are required")
		return
	}
	contractID, book, err := s.store.LoanBook(r.Context(), c.Htx, household, season)
	if err != nil {
		s.serverError(w, "read loan book", err)
		return
	}
	b := computeBalance(book, asOf)
	writeJSON(w, http.StatusOK, map[string]any{"contract_id": contractID, "principal_outstanding_vnd": b.PrincipalVND,
		"interest_due_vnd": b.InterestVND, "advances_outstanding_vnd": b.AdvancesVND, "as_of": asOf.Format(dateLayout)})
}

func (s *Server) readDisbursement(w http.ResponseWriter, r *http.Request, c Claims) {
	id := r.URL.Query().Get("delivery_id")
	if !uuidPattern.MatchString(id) {
		badQuery(w, "delivery_id is required")
		return
	}
	d, found, err := s.store.GetDelivery(r.Context(), c.Htx, id)
	if err != nil {
		s.serverError(w, "read delivery", err)
		return
	}
	if !found || d.Status != "CONFIRMED" || d.ConfirmedAt == nil {
		notFoundJSON(w) // a delivery nobody confirmed is not a disbursement
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"delivery_id": d.ID, "contract_id": d.ContractID, "household_id": d.HouseholdID,
		"season_code": d.SeasonCode, "confirmed_at": d.ConfirmedAt.UTC().Format(time.RFC3339), "amount_vnd": d.AmountVND})
}

func (s *Server) readRepayment(w http.ResponseWriter, r *http.Request, c Claims) {
	id := r.URL.Query().Get("repayment_id")
	if !uuidPattern.MatchString(id) {
		badQuery(w, "repayment_id is required")
		return
	}
	rep, found, err := s.store.GetRepayment(r.Context(), c.Htx, id)
	if err != nil {
		s.serverError(w, "read repayment", err)
		return
	}
	if !found {
		notFoundJSON(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"repayment_id": rep.ID, "contract_id": rep.ContractID, "household_id": rep.HouseholdID,
		"season_code": rep.SeasonCode, "paid_on": rep.PaidOn.Format(dateLayout), "amount_vnd": rep.AmountVND, "kind": rep.Kind})
}
