// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"strconv"
)

// SeasonsPage is the data of the season list.
type SeasonsPage struct {
	Seasons []Season
	CanEdit bool
}

func (s *Server) seasonsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	seasons, err := s.store.Seasons(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list seasons", err)
		return
	}
	s.render(w, r, status, "seasons", "Vụ lúa và lịch thời vụ", errMsg, "", SeasonsPage{Seasons: seasons, CanEdit: isOffice(c)})
}

func (s *Server) listSeasons(w http.ResponseWriter, r *http.Request, c Claims) {
	s.seasonsPage(w, r, c, http.StatusOK, "")
}

func (s *Server) saveSeason(w http.ResponseWriter, r *http.Request, c Claims) {
	x := Season{Code: r.Form.Get("code"), Name: trimmed(r.Form.Get("name")), SowFrom: r.Form.Get("sow_from"), SowTo: r.Form.Get("sow_to")}
	if err := s.store.SaveSeason(r.Context(), c.Htx, x); err != nil {
		if status, msg := failure(err); status != 0 {
			s.seasonsPage(w, r, c, status, msg)
			return
		}
		s.serverError(w, "save season", err)
		return
	}
	s.redirect(w, r, "/seasons")
}

// StageRow is one milestone with its label and whether it is overdue (planned before today and not done).
type StageRow struct {
	Stage   Stage
	Label   string
	Overdue bool
}

// PlantingRow is one planting of a season with its calendar.
type PlantingRow struct {
	Planting Planting
	PlotName string
	Outside  bool // the sowing day is outside the season's window (a warning, not a refusal)
	Stages   []StageRow
}

// SeasonPage is the data of one season.
type SeasonPage struct {
	Season    Season
	Rows      []PlantingRow
	FreePlots []Plot // active plots with no planting in this season
	CanEdit   bool
	Today     string
}

// seasonPage shows one season; a season that is not in the cooperative is a 404.
func (s *Server) seasonPage(w http.ResponseWriter, r *http.Request, c Claims, code string, status int, errMsg, notice string) {
	ctx := r.Context()
	if !seasonCodePattern.MatchString(code) {
		http.NotFound(w, r)
		return
	}
	season, plantings, stages, found, err := s.store.Season(ctx, c.Htx, code)
	if err != nil {
		s.serverError(w, "get season", err)
		return
	}
	if !found {
		http.NotFound(w, r)
		return
	}
	plots, err := s.store.Plots(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list plots", err)
		return
	}
	today := s.today()
	page := SeasonPage{Season: season, CanEdit: isOffice(c) && season.Status == "OPEN", Today: today}
	names, planted := map[string]string{}, map[string]bool{}
	for _, p := range plots {
		names[p.Code] = p.Name
	}
	for _, p := range plantings {
		planted[p.PlotCode] = true
		row := PlantingRow{Planting: p, PlotName: names[p.PlotCode], Outside: sowedOutsideSeason(season, p.SowedOn)}
		for _, x := range stages {
			if x.PlotCode == p.PlotCode {
				row.Stages = append(row.Stages, StageRow{Stage: x, Label: stageLabel(x.Stage), Overdue: x.DoneOn == "" && x.PlannedOn < today})
			}
		}
		page.Rows = append(page.Rows, row)
	}
	for _, p := range plots {
		if p.Active && !planted[p.Code] {
			page.FreePlots = append(page.FreePlots, p)
		}
	}
	s.render(w, r, status, "season", "Vụ "+season.Code, errMsg, notice, page)
}

func (s *Server) showSeason(w http.ResponseWriter, r *http.Request, c Claims) {
	s.seasonPage(w, r, c, r.PathValue("code"), http.StatusOK, "", "")
}

// addPlanting records a sowing and its six milestones. A sowing outside the season's window is stored, and the page says so.
func (s *Server) addPlanting(w http.ResponseWriter, r *http.Request, c Claims) {
	code := r.PathValue("code")
	season, _, _, found, err := s.store.Season(r.Context(), c.Htx, code)
	if err != nil {
		s.serverError(w, "get season", err)
		return
	}
	if !found {
		http.NotFound(w, r)
		return
	}
	days, err := strconv.Atoi(trimmed(r.Form.Get("duration_days")))
	if err != nil {
		s.seasonPage(w, r, c, code, http.StatusBadRequest, "Thời gian sinh trưởng là số ngày, từ 80 đến 150.", "")
		return
	}
	p := Planting{SeasonCode: code, PlotCode: r.Form.Get("plot_code"), Variety: trimmed(r.Form.Get("variety")), DurationDays: days,
		SowedOn: r.Form.Get("sowed_on"), ShrimpSeasonCode: trimmed(r.Form.Get("shrimp_season_code"))}
	if err := s.store.AddPlanting(r.Context(), c.Htx, p, s.today(), c.Sub, c.Name); err != nil {
		if status, msg := failure(err); status != 0 {
			s.seasonPage(w, r, c, code, status, msg, "")
			return
		}
		s.serverError(w, "add planting", err)
		return
	}
	if sowedOutsideSeason(season, p.SowedOn) {
		s.seasonPage(w, r, c, code, http.StatusOK, "", "Đã ghi gieo sạ của thửa "+p.PlotCode+", nhưng ngày sạ "+viDay(p.SowedOn)+" nằm ngoài khung xuống giống của vụ ("+viDay(season.SowFrom)+" đến "+viDay(season.SowTo)+").")
		return
	}
	s.redirect(w, r, "/seasons/"+code)
}

// saveStage moves a milestone's planned day and marks it done or not done. An empty planned day leaves it alone; the done day is
// cleared when the field is sent empty and is never in the future.
func (s *Server) saveStage(w http.ResponseWriter, r *http.Request, c Claims) {
	code := r.PathValue("code")
	if _, _, _, found, err := s.store.Season(r.Context(), c.Htx, code); err != nil {
		s.serverError(w, "get season", err)
		return
	} else if !found {
		http.NotFound(w, r)
		return
	}
	var plannedOn, doneOn *string
	if v := r.Form.Get("planned_on"); v != "" {
		plannedOn = &v
	}
	if _, sent := r.Form["done_on"]; sent {
		v := r.Form.Get("done_on")
		if v != "" && !validDate(v) {
			s.seasonPage(w, r, c, code, http.StatusBadRequest, "Ngày làm không hợp lệ.", "")
			return
		}
		if v > s.today() {
			s.seasonPage(w, r, c, code, http.StatusBadRequest, "Ngày làm không được ở tương lai.", "")
			return
		}
		doneOn = &v
	}
	if err := s.store.SaveStage(r.Context(), c.Htx, code, r.Form.Get("plot_code"), r.Form.Get("stage"), plannedOn, doneOn); err != nil {
		if status, msg := failure(err); status != 0 {
			s.seasonPage(w, r, c, code, status, msg, "")
			return
		}
		s.serverError(w, "save stage", err)
		return
	}
	s.redirect(w, r, "/seasons/"+code)
}

func (s *Server) closeSeason(w http.ResponseWriter, r *http.Request, c Claims) {
	code := r.PathValue("code")
	if _, _, _, found, err := s.store.Season(r.Context(), c.Htx, code); err != nil {
		s.serverError(w, "get season", err)
		return
	} else if !found {
		http.NotFound(w, r)
		return
	}
	if err := s.store.CloseSeason(r.Context(), c.Htx, code); err != nil {
		s.serverError(w, "close season", err)
		return
	}
	s.redirect(w, r, "/seasons/"+code)
}
