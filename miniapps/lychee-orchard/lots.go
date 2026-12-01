// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/http"
	"strconv"
)

const lotsShown = 100

// LotsPage is the data of the harvest lots page.
type LotsPage struct {
	Lots   []HarvestLot
	Blocks []Block // the active blocks
	Today  string
	Min    string // the earliest harvest date the form accepts
}

func (s *Server) lotsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	ctx := r.Context()
	blocks, err := s.store.Blocks(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list blocks", err)
		return
	}
	lots, err := s.store.Lots(ctx, c.Htx, lotsShown)
	if err != nil {
		s.serverError(w, "list lots", err)
		return
	}
	page := LotsPage{Lots: lots, Today: s.today(), Min: addDays(s.today(), -harvestBackDays)}
	for _, b := range blocks {
		if b.Active {
			page.Blocks = append(page.Blocks, b)
		}
	}
	s.render(w, r, status, "lots", "Lô thu hoạch", errMsg, "", page)
}

func (s *Server) listLots(w http.ResponseWriter, r *http.Request, c Claims) {
	s.lotsPage(w, r, c, http.StatusOK, "")
}

// addLot records a harvest lot, behind the PHI gate. The gate runs in the store, under the block lock; here only the
// audit entry is written, inside the same transaction, so a lot never exists without it.
func (s *Server) addLot(w http.ResponseWriter, r *http.Request, c Claims) {
	kg, err := strconv.Atoi(trimmed(r.Form.Get("quantity_kg")))
	if err != nil {
		s.lotsPage(w, r, c, http.StatusUnprocessableEntity, "Số kg là số nguyên từ 1 đến 100000.")
		return
	}
	in := LotInput{BlockCode: r.Form.Get("block_code"), HarvestedOn: r.Form.Get("harvested_on"), QuantityKg: kg, Source: "form",
		RecordedBySub: c.Sub, RecordedByName: c.Name}
	who := auditCaller(c)
	_, err = s.store.RecordLot(r.Context(), c.Htx, in, s.today(), hook(func(ctx context.Context, w TxResult) error {
		return s.core.RecordAudit(ctx, who, auditHarvestLot, "lot:"+w.Lot.Code,
			map[string]any{"block_code": w.Lot.BlockCode, "harvested_on": w.Lot.HarvestedOn, "quantity_kg": w.Lot.QuantityKg, "source": w.Lot.Source, "recorded_by_sub": w.Lot.RecordedBySub})
	}))
	if err != nil {
		if status, msg := failure(err); status != 0 {
			s.lotsPage(w, r, c, status, msg)
			return
		}
		s.serverError(w, "record lot", err)
		return
	}
	s.redirect(w, r, "/lots")
}
