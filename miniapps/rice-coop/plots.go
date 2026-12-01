// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/http"
	"strconv"
)

// Audit operations and their subjects. No person's name goes in the details.
const (
	auditPlotHousehold = "PLOT_HOUSEHOLD_CHANGED"
	auditAWDRecorded   = "AWD_RECORDED"
	auditLotRecorded   = "RICE_LOT_RECORDED"
)

func hasuraRole(c Claims) string {
	for _, role := range []string{"manager", "officer", "farmer"} {
		if c.Has(role) {
			return role
		}
	}
	return ""
}

func isOffice(c Claims) bool { return c.Has("manager") || c.Has("officer") }

// canWrite: the office writes on every plot of the cooperative; a farmer only on a plot whose household account is theirs.
// The store checks the same rule again under the plot lock; this one only decides what the forms offer.
func canWrite(c Claims, p Plot) bool {
	return isOffice(c) || (c.Has("farmer") && p.HouseholdUserID != "" && p.HouseholdUserID == c.Sub)
}

// households reads the households the caller may see; a core that does not answer is logged and gives none.
func (s *Server) households(r *http.Request, c Claims) ([]Household, bool) {
	list, err := s.core.Households(r.Context(), r.Header.Get("Authorization"), hasuraRole(c))
	if err != nil {
		s.logf("households: %v", err)
		return nil, false
	}
	return list, true
}

func findHousehold(list []Household, id string) (Household, bool) {
	for _, h := range list {
		if h.ID == id {
			return h, true
		}
	}
	return Household{}, false
}

// PlotRow is one line of the plot list.
type PlotRow struct {
	Plot      Plot
	Household string // the household's name, "" when none is set or the core did not answer
	Rotation  string
}

// PlotsPage is the data of the plot list.
type PlotsPage struct {
	Rows            []PlotRow
	CanEdit         bool
	Households      []Household
	HouseholdsKnown bool // false when the core did not answer: the household can then not be changed
	Rotations       []Option
	Edit            *Plot // the plot whose values the form starts with (?edit=<code>), nil for a new one
}

func (s *Server) plotsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	plots, err := s.store.Plots(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list plots", err)
		return
	}
	households, known := s.households(r, c)
	page := PlotsPage{CanEdit: isOffice(c), Households: households, HouseholdsKnown: known, Rotations: rotationOptions}
	for _, p := range plots {
		if code := r.Form.Get("edit"); code != "" && p.Code == code && isOffice(c) {
			edit := p
			page.Edit = &edit
		}
		row := PlotRow{Plot: p, Rotation: optionLabel(rotationOptions, p.Rotation)}
		if h, ok := findHousehold(households, p.HouseholdID); ok {
			row.Household = h.Name
		}
		page.Rows = append(page.Rows, row)
	}
	s.render(w, r, status, "plots", "Thửa ruộng", errMsg, "", page)
}

func (s *Server) listPlots(w http.ResponseWriter, r *http.Request, c Claims) {
	s.plotsPage(w, r, c, http.StatusOK, "")
}

// savePlot adds a plot or changes one (the code names it). The household is kept when the form leaves it out or the core does
// not answer, and a new household must be one the caller can read in the core.
func (s *Server) savePlot(w http.ResponseWriter, r *http.Request, c Claims) {
	ctx := r.Context()
	plot := Plot{Code: r.Form.Get("code"), Name: trimmed(r.Form.Get("name")), AWDEnrolled: r.Form.Get("awd_enrolled") != "",
		Rotation: r.Form.Get("rotation"), ShrimpPondCode: trimmed(r.Form.Get("shrimp_pond_code"))}
	area, err := strconv.Atoi(trimmed(r.Form.Get("area_m2")))
	if err != nil {
		s.plotsPage(w, r, c, http.StatusBadRequest, "Diện tích là số nguyên, từ 0 trở lên.")
		return
	}
	plot.AreaM2 = area
	if err := validatePlot(plot); err != nil {
		status, msg := failure(err)
		s.plotsPage(w, r, c, status, msg)
		return
	}
	before, existed, err := s.store.Plot(ctx, c.Htx, plot.Code)
	if err != nil {
		s.serverError(w, "get plot", err)
		return
	}
	if existed {
		plot.HouseholdID, plot.HouseholdUserID = before.HouseholdID, before.HouseholdUserID
	}
	if _, sent := r.Form["household_id"]; sent {
		// An empty choice keeps the household the plot has (a new plot has none); "-" is the explicit unlink.
		plot.HouseholdID = r.Form.Get("household_id")
		switch plot.HouseholdID {
		case "":
			plot.HouseholdID = before.HouseholdID
			plot.HouseholdUserID = before.HouseholdUserID
			if !existed {
				plot.HouseholdID, plot.HouseholdUserID = "", ""
			}
		case "-":
			plot.HouseholdID, plot.HouseholdUserID = "", ""
		}
		if plot.HouseholdID != "" {
			// While the core answers, the account is copied at every save (the household may have got or changed its account); the old
			// value stays only when the core does not answer and the household is the same one.
			list, known := s.households(r, c)
			switch {
			case known:
				chosen, ok := findHousehold(list, plot.HouseholdID)
				if !ok {
					s.plotsPage(w, r, c, http.StatusUnprocessableEntity, "Hộ không có trong danh sách nông hộ của HTX.")
					return
				}
				plot.HouseholdUserID = chosen.KeycloakUserID // the account that may write on the plot and hears its notices
			case existed && before.HouseholdID == plot.HouseholdID:
				// keep the account copied before
			default:
				s.plotsPage(w, r, c, http.StatusBadGateway, "Chưa đọc được danh sách nông hộ từ lõi, nên chưa đổi được hộ. Thử lại sau.")
				return
			}
		}
	}
	// A change of household changes who may write on the plot: it is audited first, so nothing changes when the core does not take it.
	if before.HouseholdID != plot.HouseholdID {
		callCtx, cancel := context.WithTimeout(ctx, coreHookTimeout)
		err := s.core.RecordAudit(callCtx, auditCaller(c), auditPlotHousehold, "plot:"+plot.Code,
			map[string]any{"from_household_id": before.HouseholdID, "to_household_id": plot.HouseholdID, "changed_by_sub": c.Sub})
		cancel()
		if err != nil {
			s.logf("audit household change: %v", err)
			s.plotsPage(w, r, c, http.StatusBadGateway, coreNotAcceptedText)
			return
		}
	}
	if err := s.store.SavePlot(ctx, c.Htx, plot); err != nil {
		if status, msg := failure(err); status != 0 {
			s.plotsPage(w, r, c, status, msg)
			return
		}
		s.serverError(w, "save plot", err)
		return
	}
	s.redirect(w, r, "/plots")
}

func (s *Server) deactivatePlot(w http.ResponseWriter, r *http.Request, c Claims) {
	code := r.PathValue("code")
	if !codePattern.MatchString(code) {
		http.NotFound(w, r)
		return
	}
	if _, found, err := s.store.Plot(r.Context(), c.Htx, code); err != nil {
		s.serverError(w, "get plot", err)
		return
	} else if !found {
		http.NotFound(w, r)
		return
	}
	if err := s.store.DeactivatePlot(r.Context(), c.Htx, code); err != nil {
		s.serverError(w, "deactivate plot", err)
		return
	}
	s.redirect(w, r, "/plots")
}
