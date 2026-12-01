// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/http"
	"regexp"
)

var (
	batchCodePattern = regexp.MustCompile(`^[A-Z0-9_-]{1,20}-XK-[0-9]{8}-[0-9]{1,6}$`)
	lotCodePattern   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,70}$`)
)

// BatchesPage is the data of the export batch list.
type BatchesPage struct {
	Batches []ExportBatch
	Markets []Option
}

func (s *Server) batchesPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	batches, err := s.store.Batches(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list batches", err)
		return
	}
	s.render(w, r, status, "batches", "Lô xuất khẩu", errMsg, "", BatchesPage{Batches: batches, Markets: marketOptions})
}

func (s *Server) listBatches(w http.ResponseWriter, r *http.Request, c Claims) {
	s.batchesPage(w, r, c, http.StatusOK, "")
}

func (s *Server) createBatch(w http.ResponseWriter, r *http.Request, c Claims) {
	batch, err := s.store.CreateBatch(r.Context(), c.Htx, BatchInput{Market: r.Form.Get("market"), PackhouseCode: trimmed(r.Form.Get("packhouse_code")),
		CreatedBySub: c.Sub, CreatedByName: c.Name}, s.today())
	if err != nil {
		if status, msg := failure(err); status != 0 {
			s.batchesPage(w, r, c, status, msg)
			return
		}
		s.serverError(w, "create batch", err)
		return
	}
	s.redirect(w, r, "/batches/"+batch.Code)
}

// BatchPage is the data of one export batch.
type BatchPage struct {
	Batch     ExportBatch
	MarketVI  string
	Lots      []HarvestLot
	TotalKg   int
	Available []HarvestLot // lots in no batch and not flagged: the ones that can be added
	Problem   string       // why the batch cannot be closed now, "" when it can
	Open      bool
	CanClose  bool
	NeedsIrr  bool
	Irr       Irradiation
}

func (s *Server) batchPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg, code string) {
	ctx := r.Context()
	batch, lots, found, err := s.store.Batch(ctx, c.Htx, code)
	if err != nil {
		s.serverError(w, "get batch", err)
		return
	}
	if !found {
		http.NotFound(w, r)
		return
	}
	page := BatchPage{Batch: batch, MarketVI: marketLabel(batch.Market), Lots: lots, Open: batch.Status == "OPEN", CanClose: c.Has("manager"), NeedsIrr: needsIrradiation(batch.Market)}
	for _, l := range lots {
		page.TotalKg += l.QuantityKg
	}
	if batch.Irradiation != nil {
		page.Irr = *batch.Irradiation
	}
	if page.Open {
		page.Problem = closeProblem(batch, lots)
		all, err := s.store.Lots(ctx, c.Htx, 200)
		if err != nil {
			s.serverError(w, "list lots", err)
			return
		}
		for _, l := range all {
			if l.ExportBatchCode == "" && !l.PhiBreach {
				page.Available = append(page.Available, l)
			}
		}
	}
	s.render(w, r, status, "batch", "Lô xuất khẩu "+code, errMsg, "", page)
}

func (s *Server) showBatch(w http.ResponseWriter, r *http.Request, c Claims) {
	code := r.PathValue("code")
	if !batchCodePattern.MatchString(code) {
		http.NotFound(w, r)
		return
	}
	s.batchPage(w, r, c, http.StatusOK, "", code)
}

// batchAction runs one write on a batch and goes back to its page; a refusal shows the page again with the text.
func (s *Server) batchAction(w http.ResponseWriter, r *http.Request, c Claims, write func(ctx context.Context, code string) error) {
	code := r.PathValue("code")
	if !batchCodePattern.MatchString(code) {
		http.NotFound(w, r)
		return
	}
	if err := write(r.Context(), code); err != nil {
		if status, msg := failure(err); status != 0 {
			s.batchPage(w, r, c, status, msg, code)
			return
		}
		s.serverError(w, "batch write", err)
		return
	}
	s.redirect(w, r, "/batches/"+code)
}

func (s *Server) addBatchLot(w http.ResponseWriter, r *http.Request, c Claims) {
	lot := r.Form.Get("lot_code")
	s.batchAction(w, r, c, func(ctx context.Context, code string) error {
		if !lotCodePattern.MatchString(lot) {
			return &RuleError{"Chọn một lô thu hoạch."}
		}
		return s.store.AddLot(ctx, c.Htx, code, lot)
	})
}

func (s *Server) removeBatchLot(w http.ResponseWriter, r *http.Request, c Claims) {
	lot := r.PathValue("lot")
	s.batchAction(w, r, c, func(ctx context.Context, code string) error {
		if !lotCodePattern.MatchString(lot) {
			return &RuleError{"Chọn một lô thu hoạch."}
		}
		return s.store.RemoveLot(ctx, c.Htx, code, lot)
	})
}

func (s *Server) saveIrradiation(w http.ResponseWriter, r *http.Request, c Claims) {
	dose, err := parseFinite(trimmed(r.Form.Get("dose_kgy")))
	irr := Irradiation{Facility: trimmed(r.Form.Get("facility")), On: r.Form.Get("irradiated_on"), DoseKgy: dose, CertNo: trimmed(r.Form.Get("cert_no"))}
	s.batchAction(w, r, c, func(ctx context.Context, code string) error {
		if err != nil {
			return &RuleError{"Liều chiếu xạ là số kGy lớn hơn 0."}
		}
		who := auditCaller(c)
		return s.store.SaveIrradiation(ctx, c.Htx, code, irr, hook(func(ctx context.Context, w TxResult) error {
			return s.core.RecordAudit(ctx, who, auditIrradiation, "batch:"+w.BatchCode, map[string]any{"facility": irr.Facility, "irradiated_on": irr.On,
				"dose_kgy": irr.DoseKgy, "cert_no": irr.CertNo, "recorded_by_sub": c.Sub})
		}))
	})
}

// closeBatch closes a batch (the manager only). The audit entry and the event are written inside the closing transaction:
// when the core does not take them, the batch stays open.
func (s *Server) closeBatch(w http.ResponseWriter, r *http.Request, c Claims) {
	who := auditCaller(c)
	s.batchAction(w, r, c, func(ctx context.Context, code string) error {
		blocks, err := s.store.Blocks(ctx, c.Htx)
		if err != nil {
			return err
		}
		householdOf := map[string]string{}
		for _, b := range blocks {
			householdOf[b.Code] = b.HouseholdID
		}
		_, _, err = s.store.CloseBatch(ctx, c.Htx, code, c.Sub, hook(func(ctx context.Context, w TxResult) error {
			codes, total := make([]string, 0, len(w.Lots)), 0
			for _, l := range w.Lots {
				codes, total = append(codes, l.Code), total+l.QuantityKg
			}
			if err := s.core.RecordAudit(ctx, who, auditBatchClosed, "batch:"+w.Batch.Code, map[string]any{"market": w.Batch.Market, "lots": codes, "total_kg": total, "closed_by_sub": c.Sub}); err != nil {
				return err
			}
			topic, subject, payload := exportEvent(*w.Batch, w.Lots, householdOf)
			return s.core.EmitEvent(ctx, who, topic, subject, payload)
		}))
		return err
	})
}
