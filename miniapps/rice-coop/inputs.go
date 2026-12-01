// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"strconv"
)

const inputsShown = 100

// InputRow is one line of the input log.
type InputRow struct {
	Input InputLog
	Kind  string
}

// InputsPage is the data of the input log.
type InputsPage struct {
	Rows    []InputRow
	Seasons []Season // the open seasons
	Plots   []Plot   // the active plots the caller may write on
	Kinds   []Option
	Units   []Option
	Today   string
	Min     string // the earliest day the form accepts
}

func (s *Server) inputsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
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
	inputs, err := s.store.Inputs(ctx, c.Htx, "", inputsShown)
	if err != nil {
		s.serverError(w, "list inputs", err)
		return
	}
	page := InputsPage{Kinds: inputKindOptions, Units: inputUnitOptions, Today: s.today(), Min: addDays(s.today(), -inputBackDays)}
	for _, x := range seasons {
		if x.Status == "OPEN" {
			page.Seasons = append(page.Seasons, x)
		}
	}
	for _, p := range plots {
		if p.Active && canWrite(c, p) {
			page.Plots = append(page.Plots, p)
		}
	}
	for _, x := range inputs {
		page.Rows = append(page.Rows, InputRow{Input: x, Kind: optionLabel(inputKindOptions, x.Kind)})
	}
	s.render(w, r, status, "inputs", "Nhật ký vật tư", errMsg, "", page)
}

func (s *Server) listInputs(w http.ResponseWriter, r *http.Request, c Claims) {
	s.inputsPage(w, r, c, http.StatusOK, "")
}

// addInput records an input. A farmer writes only on the plot of their own household, which the store checks again on the locked row.
func (s *Server) addInput(w http.ResponseWriter, r *http.Request, c Claims) {
	amount, err := strconv.ParseFloat(trimmed(r.Form.Get("amount")), 64)
	if err != nil {
		s.inputsPage(w, r, c, http.StatusBadRequest, "Lượng là một số.")
		return
	}
	in := InputInput{SeasonCode: r.Form.Get("season_code"), PlotCode: r.Form.Get("plot_code"), AppliedOn: r.Form.Get("applied_on"), Kind: r.Form.Get("kind"),
		Product: trimmed(r.Form.Get("product")), Amount: amount, Unit: r.Form.Get("unit"), RecordedBySub: c.Sub, RecordedByName: c.Name}
	if !isOffice(c) {
		in.OwnerSub = c.Sub
	}
	if _, err := s.store.AddInput(r.Context(), c.Htx, in, s.today()); err != nil {
		if status, msg := failure(err); status != 0 {
			s.inputsPage(w, r, c, status, msg)
			return
		}
		s.serverError(w, "add input", err)
		return
	}
	s.redirect(w, r, "/inputs")
}
