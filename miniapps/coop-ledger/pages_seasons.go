// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"
)

// The seasons calendar and the documents waiting for a member: both are kept by the manager and the accountant.

const maxSeasonName = 80

type SeasonsPage struct {
	Seasons []Season
	Today   string
}

func (s *Server) seasonsPage(w http.ResponseWriter, r *http.Request, status int, htx, errMsg string) {
	list, err := s.store.ListSeasons(r.Context(), htx)
	if err != nil {
		s.serverError(w, "list seasons", err)
		return
	}
	s.render(w, r, status, "seasons", "Lịch vụ", errMsg, "", SeasonsPage{Seasons: list, Today: vietnamDay(s.cfg.Now()).Format(dateLayout)})
}

func (s *Server) listSeasons(w http.ResponseWriter, r *http.Request, c Claims) {
	s.seasonsPage(w, r, http.StatusOK, c.Htx, "")
}

func (s *Server) addSeason(w http.ResponseWriter, r *http.Request, c Claims) {
	se := Season{Code: strings.TrimSpace(r.Form.Get("code")), Name: strings.TrimSpace(r.Form.Get("name"))}
	var okFrom, okTo bool
	se.StartsOn, okFrom = parseDay(r.Form.Get("starts_on"))
	se.EndsOn, okTo = parseDay(r.Form.Get("ends_on"))
	switch {
	case !seasonPattern.MatchString(se.Code):
		s.seasonsPage(w, r, http.StatusUnprocessableEntity, c.Htx, `Mã vụ gồm chữ, số, "-" hoặc "_", tối đa 20 ký tự.`)
		return
	case se.Name == "" || utf8.RuneCountInString(se.Name) > maxSeasonName:
		s.seasonsPage(w, r, http.StatusUnprocessableEntity, c.Htx, "Tên vụ từ 1 đến 80 ký tự.")
		return
	case !okFrom || !okTo || se.EndsOn.Before(se.StartsOn):
		s.seasonsPage(w, r, http.StatusUnprocessableEntity, c.Htx, "Ngày bắt đầu và ngày kết thúc phải là ngày hợp lệ, kết thúc không trước bắt đầu.")
		return
	}
	switch err := s.store.AddSeason(r.Context(), c.Htx, se); {
	case errors.Is(err, errDuplicate):
		s.seasonsPage(w, r, http.StatusConflict, c.Htx, "Mã vụ "+se.Code+" đã có.")
	case errors.Is(err, errOverlap):
		s.seasonsPage(w, r, http.StatusConflict, c.Htx, "Các ngày của vụ này trùng với một vụ khác. Khoảng ngày của các vụ không chồng nhau.")
	case err != nil:
		s.serverError(w, "add season", err)
	default:
		s.redirect(w, r, "/seasons")
	}
}

func (s *Server) deleteSeason(w http.ResponseWriter, r *http.Request, c Claims) {
	if err := s.store.DeleteSeason(r.Context(), c.Htx, r.PathValue("code")); errors.Is(err, errInUse) {
		s.seasonsPage(w, r, http.StatusConflict, c.Htx, "Vụ này đã có bút toán hoặc bảng quyết toán nên không xoá được.")
		return
	} else if err != nil {
		s.serverError(w, "delete season", err)
		return
	}
	s.redirect(w, r, "/seasons")
}

type UnassignedPage struct {
	Documents  []Unassigned
	Households []Household
	Known      bool
}

func (s *Server) unassignedPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	list, err := s.store.ListUnassigned(r.Context(), c.Htx)
	if err != nil {
		s.serverError(w, "list unassigned", err)
		return
	}
	page := UnassignedPage{Documents: list}
	page.Households, page.Known = s.households(r, c)
	s.render(w, r, status, "unassigned", "Chứng từ chưa gán hộ", errMsg, "", page)
}

func (s *Server) listUnassigned(w http.ResponseWriter, r *http.Request, c Claims) {
	s.unassignedPage(w, r, c, http.StatusOK, "")
}

// assignDocument gives a waiting document its member: the ledger posts it then, with the document's own source_ref.
func (s *Server) assignDocument(w http.ResponseWriter, r *http.Request, c Claims) {
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	list, known := s.households(r, c)
	if !known {
		s.unassignedPage(w, r, c, http.StatusBadGateway, "Chưa đọc được danh sách nông hộ từ lõi. Thử lại sau.")
		return
	}
	h, ok := findHousehold(list, r.Form.Get("household_id"))
	if !ok {
		s.unassignedPage(w, r, c, http.StatusUnprocessableEntity, "Thành viên không có trong danh sách nông hộ của HTX.")
		return
	}
	done, err := s.store.AssignDocument(r.Context(), c.Htx, id, h.ID, h.Name, c.Name)
	if err != nil {
		s.serverError(w, "assign document", err)
		return
	}
	if !done {
		s.unassignedPage(w, r, c, http.StatusConflict, "Chứng từ đã được gán hoặc đã huỷ.")
		return
	}
	s.redirect(w, r, "/unassigned")
}
