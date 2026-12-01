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
	Lots    []RiceLot
	Seasons []Season // the open seasons
	Plots   []Plot   // the active plots
	Today   string
	Min     string // the earliest harvest date the form accepts
}

func (s *Server) lotsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	ctx := r.Context()
	seasons, err := s.store.Seasons(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list seasons", err)
		return
	}
	plots, err := s.store.Plots(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list plots", err)
		return
	}
	lots, err := s.store.Lots(ctx, c.Htx, lotsShown)
	if err != nil {
		s.serverError(w, "list lots", err)
		return
	}
	page := LotsPage{Lots: lots, Today: s.today(), Min: addDays(s.today(), -harvestBackDays)}
	for _, x := range seasons {
		if x.Status == "OPEN" {
			page.Seasons = append(page.Seasons, x)
		}
	}
	for _, p := range plots {
		if p.Active {
			page.Plots = append(page.Plots, p)
		}
	}
	s.render(w, r, status, "lots", "Lô thu hoạch", errMsg, "", page)
}

func (s *Server) listLots(w http.ResponseWriter, r *http.Request, c Claims) {
	s.lotsPage(w, r, c, http.StatusOK, "")
}

// addLot records a harvest lot. The audit entry and the event are written inside the same transaction (the hook), so a lot never
// exists without them: the core does not take them, nothing is stored and the page says 502.
func (s *Server) addLot(w http.ResponseWriter, r *http.Request, c Claims) {
	kg, err := strconv.Atoi(trimmed(r.Form.Get("weight_kg")))
	if err != nil {
		s.lotsPage(w, r, c, http.StatusBadRequest, "Khối lượng là số nguyên kg, từ 1 đến 200000.")
		return
	}
	in := LotInput{SeasonCode: r.Form.Get("season_code"), PlotCode: r.Form.Get("plot_code"), HarvestedOn: r.Form.Get("harvested_on"), WeightKg: kg,
		RecordedBySub: c.Sub, RecordedByName: c.Name}
	if v := trimmed(r.Form.Get("moisture_pct")); v != "" {
		moisture, err := strconv.ParseFloat(v, 64)
		if err != nil {
			s.lotsPage(w, r, c, http.StatusBadRequest, "Độ ẩm là một số từ 5 đến 40 (%).")
			return
		}
		in.MoisturePct = &moisture
	}
	who := auditCaller(c)
	_, err = s.store.AddLot(r.Context(), c.Htx, in, s.today(), hook(func(ctx context.Context, w TxResult) error {
		l := *w.Lot
		if err := s.core.RecordAudit(ctx, who, auditLotRecorded, "lot:"+l.Code,
			map[string]any{"season_code": l.SeasonCode, "plot_code": l.PlotCode, "harvested_on": l.HarvestedOn, "weight_kg": l.WeightKg, "recorded_by_sub": l.RecordedBySub}); err != nil {
			return err
		}
		topic, subject, payload := harvestEvent(l, w.HouseholdID)
		return s.core.EmitEvent(ctx, who, topic, subject, payload)
	}))
	if err != nil {
		if status, msg := failure(err); status != 0 {
			s.lotsPage(w, r, c, status, msg)
			return
		}
		s.serverError(w, "add lot", err)
		return
	}
	s.redirect(w, r, "/lots")
}
