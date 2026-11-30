// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"
)

const (
	maxDoseChars   = 120
	logsShown      = 100
	maxLogBackDays = 60 // a line can be written up to 60 days after the work, never ahead of it
)

// activityLabels name the activities of the cultivation log.
var activityLabels = map[string]string{
	"SPRAY": "Phun thuốc", "FERTILIZE": "Bón phân", "BAG_FRUIT": "Bao trái", "PRUNE": "Tỉa cành", "WATER": "Tưới nước",
}

const msgAlreadyCorrected = "Dòng này đã được đính chính rồi, không đính chính thêm lần nữa. Hãy xem dòng đính chính trong danh sách."

// LogsPage is the data of the cultivation log.
type LogsPage struct {
	Orchards   []Orchard
	Pesticides []Pesticide
	Logs       []CultivationLog
	Filter     string // the orchard code the list is limited to, or ""
	Correcting *CultivationLog
	Today      string
}

func (s *Server) logsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string, correcting *CultivationLog) {
	ctx := r.Context()
	orchards, err := s.store.ListOrchards(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list orchards", err)
		return
	}
	pesticides, err := s.store.ListPesticides(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list pesticides", err)
		return
	}
	page := LogsPage{Filter: r.Form.Get("orchard"), Correcting: correcting, Today: s.today().Format(dateLayout)}
	orchardID := ""
	for _, o := range orchards {
		if o.Active {
			page.Orchards = append(page.Orchards, o)
		}
		if o.Code == page.Filter {
			orchardID = o.ID
		}
	}
	if page.Filter != "" && orchardID == "" {
		page.Filter = ""
	}
	for _, p := range pesticides {
		if p.Active {
			page.Pesticides = append(page.Pesticides, p)
		}
	}
	if page.Logs, err = s.store.ListLogs(ctx, c.Htx, orchardID, logsShown); err != nil {
		s.serverError(w, "list logs", err)
		return
	}
	s.render(w, r, status, "logs", "Nhật ký canh tác", errMsg, "", page)
}

func (s *Server) listLogs(w http.ResponseWriter, r *http.Request, c Claims) {
	s.logsPage(w, r, c, http.StatusOK, "", nil)
}

// showCorrection is the form that replaces one line.
func (s *Server) showCorrection(w http.ResponseWriter, r *http.Request, c Claims) {
	line, ok := s.findLog(w, r, c)
	if !ok {
		return
	}
	s.logsPage(w, r, c, http.StatusOK, "", &line)
}

func (s *Server) findLog(w http.ResponseWriter, r *http.Request, c Claims) (CultivationLog, bool) {
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		http.NotFound(w, r)
		return CultivationLog{}, false
	}
	line, found, err := s.store.GetLog(r.Context(), c.Htx, id)
	if err != nil {
		s.serverError(w, "get log", err)
		return CultivationLog{}, false
	}
	if !found {
		http.NotFound(w, r)
		return CultivationLog{}, false
	}
	return line, true
}

// addLog writes one line. With "corrects" it replaces an earlier line of the same orchard instead: the old line stays
// as it was (the table refuses any change) and every reader, the PHI gate included, reads the new one in its place.
func (s *Server) addLog(w http.ResponseWriter, r *http.Request, c Claims) {
	ctx := r.Context()
	var corrected *CultivationLog
	if id := r.Form.Get("corrects"); id != "" {
		if !uuidPattern.MatchString(id) {
			http.NotFound(w, r)
			return
		}
		old, found, err := s.store.GetLog(ctx, c.Htx, id)
		if err != nil {
			s.serverError(w, "get log", err)
			return
		}
		if !found {
			http.NotFound(w, r)
			return
		}
		if old.Corrected {
			s.logsPage(w, r, c, http.StatusConflict, msgAlreadyCorrected, nil)
			return
		}
		if !c.Office() && old.RecordedBySub != c.Sub {
			http.Error(w, "Nông hộ chỉ đính chính được dòng do chính mình ghi.", http.StatusForbidden)
			return
		}
		corrected = &old
	}
	line, problem, err := s.parseLog(r, c, corrected)
	if errors.Is(err, errNotOwner) || errors.Is(err, errHouseholdsUnknown) {
		if errors.Is(err, errNotOwner) {
			err = nil // a plain refusal, not a core failure
		}
		s.refuseWrite(w, err)
		return
	}
	if err != nil {
		s.serverError(w, "read log form", err)
		return
	}
	if problem != "" {
		s.logsPage(w, r, c, http.StatusUnprocessableEntity, problem, corrected)
		return
	}
	err = s.store.AddLog(ctx, c.Htx, line)
	switch {
	case errors.Is(err, errAlreadyCorrected):
		s.logsPage(w, r, c, http.StatusConflict, msgAlreadyCorrected, nil)
		return
	case errors.Is(err, errNotFound):
		s.logsPage(w, r, c, http.StatusUnprocessableEntity, "Chọn một vườn đang canh tác của HTX.", corrected)
		return
	case err != nil:
		s.serverError(w, "add log", err)
		return
	}
	s.redirect(w, r, "/field/logs")
}

// parseLog checks the form; it answers a message for the page when a field is wrong.
func (s *Server) parseLog(r *http.Request, c Claims, corrected *CultivationLog) (CultivationLog, string, error) {
	ctx := r.Context()
	line := CultivationLog{Activity: r.Form.Get("activity"), Dose: strings.TrimSpace(r.Form.Get("dose_text")),
		RecordedBySub: c.Sub, RecordedByName: c.Name}
	performed, performedOK := parseDay(r.Form.Get("performed_on"))
	today := s.today()
	switch {
	case activityLabels[line.Activity] == "":
		return line, "Chọn một công việc trong danh sách.", nil
	case !performedOK || performed.After(today) || performed.Before(today.AddDate(0, 0, -maxLogBackDays)):
		return line, "Ngày làm là ngày có thật, không sau hôm nay và không quá 60 ngày trước.", nil
	case utf8.RuneCountInString(line.Dose) > maxDoseChars:
		return line, "Liều lượng tối đa 120 ký tự.", nil
	}
	line.PerformedOn = performed
	orchardCode := r.Form.Get("orchard_code")
	if corrected != nil {
		orchardCode = corrected.OrchardCode // a correction stays on the orchard of the line it replaces
		line.CorrectsID = corrected.ID
	}
	if !ValidCode(orchardCode) {
		return line, "Chọn một vườn đang canh tác của HTX.", nil
	}
	orchard, found, err := s.store.GetOrchard(ctx, c.Htx, orchardCode)
	if err != nil {
		return line, "", err
	}
	if !found || !orchard.Active {
		return line, "Chọn một vườn đang canh tác của HTX.", nil
	}
	line.OrchardID, line.OrchardCode = orchard.ID, orchard.Code
	if allowed, err := s.mayWriteFor(r, c, orchard); err != nil {
		return line, "", err
	} else if !allowed {
		return line, "", errNotOwner
	}
	if code := r.Form.Get("cycle_code"); code != "" {
		cycles, err := s.store.ListCycles(ctx, c.Htx, orchard.ID)
		if err != nil {
			return line, "", err
		}
		for _, cycle := range cycles {
			if cycle.CycleCode == code {
				line.CycleID = cycle.ID
			}
		}
		if line.CycleID == "" {
			return line, "Đợt hoa không thuộc vườn này.", nil
		}
	}
	if line.Activity != "SPRAY" {
		return line, "", nil
	}
	pesticides, err := s.store.ListPesticides(ctx, c.Htx)
	if err != nil {
		return line, "", err
	}
	for _, p := range pesticides {
		if p.ID == r.Form.Get("pesticide_id") && p.Active {
			line.PesticideID = p.ID
		}
	}
	if line.PesticideID == "" {
		return line, "Phun thuốc thì chọn một thuốc đang dùng trong danh mục của HTX.", nil
	}
	return line, "", nil
}
