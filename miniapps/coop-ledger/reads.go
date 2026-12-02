// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import "net/http"

// The reads this plugin provides (reads.provide): the web relays a GET of another plugin with the actor client's token and
// the cooperative in X-Dxos-Htx. They answer only that cooperative's rows, only the fields below, and no name of a person.

// settlementOffset is GET /internal/reads/settlement-offset?settlement_id=: what an issued settlement took off a member's
// debt, so coop-finance records the repayment by offset. The principal is the loan; the advance is its own part.
func (s *Server) settlementOffset(w http.ResponseWriter, r *http.Request, c Claims) {
	id := r.Form.Get("settlement_id")
	if !uuidPattern.MatchString(id) {
		messageVI(w, http.StatusBadRequest, "Thiếu mã bảng quyết toán.")
		return
	}
	st, found, err := s.store.FindSettlementByID(r.Context(), c.Htx, id)
	if err != nil {
		s.serverError(w, "find settlement", err)
		return
	}
	if !found || (st.Status != "ISSUED" && st.Status != "PAID") {
		messageVI(w, http.StatusNotFound, "Không có bảng quyết toán đã phát hành với mã này.")
		return
	}
	asOf := *st.IssuedOn // a settlement written by hand has no basis day: the day it was issued
	if st.BasisAsOf != nil {
		asOf = *st.BasisAsOf
	}
	writeJSON(w, http.StatusOK, map[string]any{"settlement_id": st.ID, "household_id": st.HouseholdID, "season_code": st.SeasonCode,
		"principal_vnd": st.PrincipalVND - st.AdvancesVND, "interest_vnd": st.InterestVND, "advances_vnd": st.AdvancesVND, "issued_on": st.IssuedOn.Format(dateLayout), "as_of": asOf.Format(dateLayout)})
}

// seasonsRead is GET /internal/reads/seasons: the calendar of the cooperative's seasons.
func (s *Server) seasonsRead(w http.ResponseWriter, r *http.Request, c Claims) {
	list, err := s.store.ListSeasons(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list seasons", err)
		return
	}
	out := make([]map[string]string, 0, len(list))
	for _, se := range list {
		out = append(out, map[string]string{"code": se.Code, "name": se.Name, "starts_on": se.StartsOn.Format(dateLayout), "ends_on": se.EndsOn.Format(dateLayout)})
	}
	writeJSON(w, http.StatusOK, out)
}
