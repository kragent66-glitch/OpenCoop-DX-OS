// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/http"
	"strconv"
)

const spraysShown = 100

// Audit operations and their subjects (spec 4.4). No person's name goes in the details.
const (
	auditHarvestLot     = "HARVEST_LOT_RECORDED"
	auditSprayVoided    = "SPRAY_VOIDED"
	auditBreachFound    = "PHI_BREACH_FOUND"
	auditBreachCleared  = "PHI_BREACH_CLEARED"
	auditBatchClosed    = "EXPORT_BATCH_CLOSED"
	auditBlockHousehold = "BLOCK_HOUSEHOLD_CHANGED"
)

// breachAudit writes one audit entry for each lot a spray or a void flagged or cleared.
func (s *Server) breachAudit(ctx context.Context, who Caller, w TxResult) error {
	for _, code := range w.Breached {
		if err := s.core.RecordAudit(ctx, who, auditBreachFound, "lot:"+code, map[string]any{"spray_id": w.SprayID}); err != nil {
			return err
		}
	}
	for _, code := range w.Cleared {
		if err := s.core.RecordAudit(ctx, who, auditBreachCleared, "lot:"+code, map[string]any{"spray_id": w.SprayID}); err != nil {
			return err
		}
	}
	return nil
}

// SpraysPage is the data of the spray log.
type SpraysPage struct {
	Sprays   []Spray
	Blocks   []Block   // the blocks the caller may write on
	Products []Product // the approved products
	CanVoid  bool
	Today    string
	Min      string // the earliest spray date the form accepts
}

func (s *Server) spraysPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	ctx := r.Context()
	blocks, err := s.store.Blocks(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list blocks", err)
		return
	}
	products, err := s.store.Products(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list products", err)
		return
	}
	sprays, err := s.store.Sprays(ctx, c.Htx, "", spraysShown)
	if err != nil {
		s.serverError(w, "list sprays", err)
		return
	}
	page := SpraysPage{Sprays: sprays, CanVoid: c.Has("manager"), Today: s.today(), Min: addDays(s.today(), -sprayBackDays)}
	for _, b := range blocks {
		if b.Active && canWrite(c, b) {
			page.Blocks = append(page.Blocks, b)
		}
	}
	for _, p := range products {
		if p.Approved {
			page.Products = append(page.Products, p)
		}
	}
	s.render(w, r, status, "sprays", "Nhật ký phun thuốc", errMsg, "", page)
}

func (s *Server) listSprays(w http.ResponseWriter, r *http.Request, c Claims) {
	s.spraysPage(w, r, c, http.StatusOK, "")
}

// addSpray records a spray. A farmer writes only on the block of their own household, which the store checks again on the
// locked block row; a spray that puts an earlier lot inside its period flags the lot and audits PHI_BREACH_FOUND.
func (s *Server) addSpray(w http.ResponseWriter, r *http.Request, c Claims) {
	dose, doseErr := strconv.ParseFloat(trimmed(r.Form.Get("dose_amount")), 64)
	tanks, tanksErr := strconv.Atoi(trimmed(r.Form.Get("tanks")))
	if doseErr != nil || tanksErr != nil {
		s.spraysPage(w, r, c, http.StatusUnprocessableEntity, "Liều pha và số bình là số.")
		return
	}
	in := SprayInput{BlockCode: r.Form.Get("block_code"), SprayedOn: r.Form.Get("sprayed_on"), ProductID: r.Form.Get("product_id"), DoseAmount: dose,
		DoseUnit: r.Form.Get("dose_unit"), Tanks: tanks, RecordedBySub: c.Sub, RecordedByName: c.Name}
	if !isOffice(c) {
		in.OwnerSub = c.Sub
	}
	who := auditCaller(c)
	_, err := s.store.RecordSpray(r.Context(), c.Htx, in, s.today(), hook(func(ctx context.Context, w TxResult) error { return s.breachAudit(ctx, who, w) }))
	if err != nil {
		if status, msg := failure(err); status != 0 {
			s.spraysPage(w, r, c, status, msg)
			return
		}
		s.serverError(w, "record spray", err)
		return
	}
	s.redirect(w, r, "/sprays")
}

// voidSpray cancels a spray (the manager only): the flags of the block's lots are worked out again from the sprays left.
func (s *Server) voidSpray(w http.ResponseWriter, r *http.Request, c Claims) {
	id, reason := r.PathValue("id"), trimmed(r.Form.Get("reason"))
	who := auditCaller(c)
	_, err := s.store.VoidSpray(r.Context(), c.Htx, id, reason, c.Sub, hook(func(ctx context.Context, w TxResult) error {
		if err := s.core.RecordAudit(ctx, who, auditSprayVoided, "spray:"+w.SprayID, map[string]any{"reason": reason, "voided_by_sub": c.Sub}); err != nil {
			return err
		}
		return s.breachAudit(ctx, who, w)
	}))
	if err != nil {
		if status, msg := failure(err); status != 0 {
			s.spraysPage(w, r, c, status, msg)
			return
		}
		s.serverError(w, "void spray", err)
		return
	}
	s.redirect(w, r, "/sprays")
}
