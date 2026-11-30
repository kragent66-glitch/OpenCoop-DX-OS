// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata" // the run image has no zone database
	"unicode/utf8"
)

// vietnam is the time zone of the cooperatives; "the day it was written" and the lot date follow it.
var vietnam = func() *time.Location {
	zone, err := time.LoadLocation("Asia/Ho_Chi_Minh")
	if err != nil {
		panic(err) // time/tzdata is linked in, so this does not happen
	}
	return zone
}()

var uuidPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

const msgAlreadyCorrected = "Dòng này đã được đính chính rồi, không đính chính thêm lần nữa. Hãy xem dòng đính chính trong danh sách."

const (
	maxFeedChars  = 80
	maxNoteChars  = 200
	maxFeedingKg  = 100000
	feedingsShown = 100
)

// vietnamDay is the calendar date of t in Vietnam, as midnight UTC (the form every date in this plugin takes).
func vietnamDay(t time.Time) time.Time {
	y, m, d := t.In(vietnam).Date()
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}

// EditableToday reports whether a feeding line written at writtenAt may still be edited at now: only on the
// Vietnam calendar day it was written. After that a correcting line is added instead.
func EditableToday(writtenAt, now time.Time) bool {
	return vietnamDay(writtenAt).Equal(vietnamDay(now))
}

// FeedingInput is what the feeding form carries, after checking.
type FeedingInput struct {
	PondCode string
	FedOn    time.Time
	Feed     string
	AmountKg float64
	Note     string
	Corrects string
}

// parseFeeding checks the form fields; it returns a message for the page when one is wrong.
func parseFeeding(r *http.Request, now time.Time) (FeedingInput, string) {
	in := FeedingInput{PondCode: r.Form.Get("pond_code"), Feed: strings.TrimSpace(r.Form.Get("feed")),
		Note: strings.TrimSpace(r.Form.Get("note")), Corrects: r.Form.Get("corrects")}
	fedOn, err := time.Parse(dateLayout, r.Form.Get("fed_on"))
	if err != nil || fedOn.After(vietnamDay(now)) {
		return in, "Ngày cho ăn phải là một ngày có thật, không sau hôm nay."
	}
	in.FedOn = fedOn
	if in.Feed == "" || utf8.RuneCountInString(in.Feed) > maxFeedChars {
		return in, "Loại thức ăn hoặc chế phẩm gồm 1 đến 80 ký tự."
	}
	amount, err := strconv.ParseFloat(strings.TrimSpace(r.Form.Get("amount_kg")), 64)
	if err != nil || math.IsNaN(amount) || amount <= 0 || amount > maxFeedingKg {
		return in, "Khối lượng là số lớn hơn 0 và không quá 100000 kg."
	}
	in.AmountKg = amount
	if utf8.RuneCountInString(in.Note) > maxNoteChars {
		return in, "Ghi chú tối đa 200 ký tự."
	}
	return in, ""
}

// FeedingsPage is the data of the feedings page.
type FeedingsPage struct {
	Ponds    []Pond
	Feedings []Feeding
	Pond     string // the pond the list is limited to, or ""
	Today    string
	Form     FeedingInput
}

func (s *Server) feedingsPage(w http.ResponseWriter, r *http.Request, c Claims, status int, errMsg string) {
	ctx := r.Context()
	ponds, err := s.store.ListPonds(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list ponds", err)
		return
	}
	pond := r.Form.Get("pond")
	if !ValidPondCode(pond) {
		pond = ""
	}
	lines, err := s.store.ListFeedings(ctx, c.Htx, pond, feedingsShown)
	if err != nil {
		s.serverError(w, "list feedings", err)
		return
	}
	s.render(w, r, status, "feedings", "Nhật ký cho ăn", errMsg, "", FeedingsPage{
		Ponds: activePonds(ponds), Feedings: lines, Pond: pond, Today: vietnamDay(s.cfg.Now()).Format(dateLayout)})
}

func activePonds(ponds []Pond) []Pond {
	var active []Pond
	for _, p := range ponds {
		if p.Active {
			active = append(active, p)
		}
	}
	return active
}

func (s *Server) listFeedings(w http.ResponseWriter, r *http.Request, c Claims) {
	s.feedingsPage(w, r, c, http.StatusOK, "")
}

// canTouch: manager and officer touch any line; a farmer only the lines he or she wrote.
func canTouch(c Claims, line Feeding) bool {
	return c.Has("manager") || c.Has("officer") || line.RecordedBySub == c.Sub
}

// addFeeding writes a new line, or a correcting line when "corrects" names an earlier one.
func (s *Server) addFeeding(w http.ResponseWriter, r *http.Request, c Claims) {
	ctx := r.Context()
	in, problem := parseFeeding(r, s.cfg.Now())
	if problem != "" {
		s.feedingsPage(w, r, c, http.StatusUnprocessableEntity, problem)
		return
	}
	if in.Corrects != "" {
		if !uuidPattern.MatchString(in.Corrects) {
			http.NotFound(w, r)
			return
		}
		original, found, err := s.store.GetFeeding(ctx, c.Htx, in.Corrects)
		if err != nil {
			s.serverError(w, "get feeding", err)
			return
		}
		if !found {
			http.NotFound(w, r)
			return
		}
		if !canTouch(c, original) {
			s.forbidden(w)
			return
		}
		if original.Corrected {
			s.feedingsPage(w, r, c, http.StatusConflict, msgAlreadyCorrected)
			return
		}
		in.PondCode = original.PondCode // a correction stays on the pond of the line it corrects
	}
	if !ValidPondCode(in.PondCode) {
		s.feedingsPage(w, r, c, http.StatusUnprocessableEntity, "Chọn một ao đang nuôi của HTX.")
		return
	}
	pond, found, err := s.store.GetPond(ctx, c.Htx, in.PondCode)
	if err != nil {
		s.serverError(w, "get pond", err)
		return
	}
	if !found || !pond.Active {
		s.feedingsPage(w, r, c, http.StatusUnprocessableEntity, "Chọn một ao đang nuôi của HTX.")
		return
	}
	line := Feeding{PondCode: in.PondCode, FedOn: in.FedOn, Feed: in.Feed, AmountKg: in.AmountKg, Note: in.Note, CorrectsID: in.Corrects,
		RecordedBySub: c.Sub, RecordedByName: c.Name, CreatedAt: s.cfg.Now()}
	if err := s.store.AddFeeding(ctx, c.Htx, line); errors.Is(err, errAlreadyCorrected) {
		s.feedingsPage(w, r, c, http.StatusConflict, msgAlreadyCorrected) // two corrections arrived together
		return
	} else if err != nil {
		s.serverError(w, "add feeding", err)
		return
	}
	s.redirect(w, r, "/feedings")
}

// FeedingPage is the data of the page of one line.
type FeedingPage struct {
	Line     Feeding
	Editable bool // edit in place; otherwise only a correction can be added
}

func (s *Server) feedingLine(w http.ResponseWriter, r *http.Request, c Claims) (Feeding, bool) {
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		http.NotFound(w, r)
		return Feeding{}, false
	}
	line, found, err := s.store.GetFeeding(r.Context(), c.Htx, id)
	if err != nil {
		s.serverError(w, "get feeding", err)
		return Feeding{}, false
	}
	if !found {
		http.NotFound(w, r)
		return Feeding{}, false
	}
	if !canTouch(c, line) {
		s.forbidden(w)
		return Feeding{}, false
	}
	return line, true
}

func (s *Server) showFeeding(w http.ResponseWriter, r *http.Request, c Claims) {
	if line, ok := s.feedingLine(w, r, c); ok {
		s.render(w, r, http.StatusOK, "feeding", "Dòng nhật ký cho ăn", "", "", FeedingPage{Line: line, Editable: EditableToday(line.CreatedAt, s.cfg.Now())})
	}
}

// editFeeding changes a line in place, on the day it was written only.
func (s *Server) editFeeding(w http.ResponseWriter, r *http.Request, c Claims) {
	line, ok := s.feedingLine(w, r, c)
	if !ok {
		return
	}
	page := func(status int, message string) {
		s.render(w, r, status, "feeding", "Dòng nhật ký cho ăn", message, "", FeedingPage{Line: line, Editable: EditableToday(line.CreatedAt, s.cfg.Now())})
	}
	if !EditableToday(line.CreatedAt, s.cfg.Now()) {
		page(http.StatusConflict, "Đã qua ngày ghi, không sửa được nữa. Hãy thêm một dòng đính chính.")
		return
	}
	in, problem := parseFeeding(r, s.cfg.Now())
	if problem != "" {
		page(http.StatusUnprocessableEntity, problem)
		return
	}
	line.FedOn, line.Feed, line.AmountKg, line.Note = in.FedOn, in.Feed, in.AmountKg, in.Note
	if _, err := s.store.UpdateFeeding(r.Context(), c.Htx, line); err != nil {
		s.serverError(w, "update feeding", err)
		return
	}
	s.redirect(w, r, "/feedings")
}

const (
	maxActionFeedChars = 60 // the manifest's feed_type maxLength
	msgNoRequester     = "Thiếu người ghi nhật ký."
	// The bound of the manifest (guardrails.bounds.amount_kg): the web enforces it, the app checks it again.
	maxFeedingBoundKg   = 200
	msgFeedingOverBound = "Một lần cho ăn trên 200 kg là bất thường với một ao của HTX; kiểm lại số kg."
)

// pondInactiveText is what both the check and the action say when the pond cannot take a feeding line.
func pondInactiveText(code string) string {
	return "Ao " + code + " không có hoặc đã ngừng nuôi."
}

// pondIsActive reports whether the code names an active pond of the cooperative.
func (s *Server) pondIsActive(r *http.Request, htx, code string) (bool, error) {
	if !ValidPondCode(code) {
		return false, nil
	}
	pond, found, err := s.store.GetPond(r.Context(), htx, code)
	return found && pond.Active, err
}

// checkPondActive is the guardrail check of record_feeding: a read-only answer the web asks before it lets a draft pass.
func (s *Server) checkPondActive(w http.ResponseWriter, r *http.Request, c Claims) {
	code := r.Form.Get("pond_code")
	active, err := s.pondIsActive(r, c.Htx, code)
	if err != nil {
		s.serverError(w, "get pond", err)
		return
	}
	if !active {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "reason_vi": pondInactiveText(code)})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "reason_vi": ""})
}

// recordFeeding runs after a person approved a draft of a farmer: it writes the feeding line under the sender's name,
// on the Vietnam day the sender asked, and checks its own rules again.
func (s *Server) recordFeeding(w http.ResponseWriter, r *http.Request, c Claims) {
	if c.RequestedBy == nil {
		messageVI(w, http.StatusBadRequest, msgNoRequester)
		return
	}
	var body struct {
		PondCode string `json:"pond_code"`
		FeedType string `json:"feed_type"`
		AmountKg any    `json:"amount_kg"` // a json.Number for a number, so a quoted "12" is refused
	}
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	decoder.UseNumber()
	feed := ""
	amount, amountErr := int64(0), error(nil)
	if err := decoder.Decode(&body); err == nil {
		feed = strings.TrimSpace(body.FeedType)
		if number, isNumber := body.AmountKg.(json.Number); isNumber {
			amount, amountErr = number.Int64()
		} else {
			amountErr = errors.New("amount_kg is not a number")
		}
	}
	if feed == "" || utf8.RuneCountInString(feed) > maxActionFeedChars || amountErr != nil || amount < 1 || amount > maxFeedingKg || !ValidPondCode(body.PondCode) {
		messageVI(w, http.StatusBadRequest, "Thiếu hoặc sai mã ao, loại thức ăn hoặc số kg.")
		return
	}
	if amount > maxFeedingBoundKg {
		messageVI(w, http.StatusBadRequest, msgFeedingOverBound)
		return
	}
	active, err := s.pondIsActive(r, c.Htx, body.PondCode)
	if err != nil {
		s.serverError(w, "get pond", err)
		return
	}
	if !active {
		messageVI(w, http.StatusBadRequest, pondInactiveText(body.PondCode))
		return
	}
	at, _ := time.Parse(time.RFC3339Nano, c.RequestedBy.At) // requestedBy already parsed it
	line := Feeding{PondCode: body.PondCode, FedOn: vietnamDay(at), Feed: feed, AmountKg: float64(amount),
		RecordedBySub: c.RequestedBy.Sub, RecordedByName: c.RequestedBy.Name, CreatedAt: s.cfg.Now()}
	if err := s.store.AddFeeding(r.Context(), c.Htx, line); err != nil {
		s.serverError(w, "add feeding", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"recorded": true, "fed_on": line.FedOn.Format(dateLayout)})
}
