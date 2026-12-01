// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"errors"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxTicketKg       = 100000
	ticketsShown      = 200
	maxTicketBackDays = 7 // fruit is weighed within a week of the harvest
	maxVoidReasonLen  = 200
)

// IntakePage is the data of the intake page of one day.
type IntakePage struct {
	Day      time.Time
	Today    string
	Orchards []Orchard
	Cycles   map[string][]Cycle // orchard code -> cycles that are not closed
	Markets  []Market
	Grades   []Grade
	Tickets  []Ticket
	TotalKg  float64
	TotalVND int64
}

func (s *Server) intakePage(w http.ResponseWriter, r *http.Request, c Claims, day time.Time, status int, errMsg string, blocked bool) {
	ctx := r.Context()
	page := IntakePage{Day: day, Today: s.today().Format(dateLayout), Cycles: map[string][]Cycle{}}
	orchards, err := s.store.ListOrchards(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list orchards", err)
		return
	}
	for _, o := range orchards {
		if !o.Active {
			continue
		}
		page.Orchards = append(page.Orchards, o)
		cycles, err := s.store.ListCycles(ctx, c.Htx, o.ID)
		if err != nil {
			s.serverError(w, "list cycles", err)
			return
		}
		for _, cycle := range cycles {
			if cycle.Status != "CLOSED" {
				page.Cycles[o.Code] = append(page.Cycles[o.Code], cycle)
			}
		}
	}
	markets, err := s.store.ListMarkets(ctx, c.Htx)
	if err != nil {
		s.serverError(w, "list markets", err)
		return
	}
	for _, m := range markets {
		if m.Active {
			page.Markets = append(page.Markets, m)
		}
	}
	if page.Grades, err = s.store.ListGrades(ctx, c.Htx); err != nil {
		s.serverError(w, "list grades", err)
		return
	}
	if page.Tickets, err = s.store.ListTickets(ctx, c.Htx, day, ticketsShown); err != nil {
		s.serverError(w, "list tickets", err)
		return
	}
	for _, t := range page.Tickets {
		if !t.Voided {
			page.TotalKg += t.WeightKg
			page.TotalVND += t.AmountVND
		}
	}
	s.renderView(w, r, status, "intake", View{Title: "Phiếu cân", Error: errMsg, Blocked: blocked, Data: page})
}

func (s *Server) listTickets(w http.ResponseWriter, r *http.Request, c Claims) {
	s.intakePage(w, r, c, s.dayOf(r), http.StatusOK, "", false)
}

// createTicket weighs fruit of one grade from one orchard for one market. The multi-market PHI gate and the price
// copy run inside the store's transaction, with the orchard locked (spec, section 3.1).
func (s *Server) createTicket(w http.ResponseWriter, r *http.Request, c Claims) {
	ctx := r.Context()
	harvested, harvestedOK := parseDay(r.Form.Get("harvested_on"))
	weight, weightErr := strconv.ParseFloat(strings.TrimSpace(r.Form.Get("weight_kg")), 64)
	market, grade, orchardCode := r.Form.Get("market_code"), r.Form.Get("grade_code"), r.Form.Get("orchard_code")
	today := s.today()
	fail := func(status int, text string) { s.intakePage(w, r, c, today, status, text, false) }
	switch {
	case !harvestedOK || harvested.After(today) || harvested.Before(today.AddDate(0, 0, -maxTicketBackDays)):
		fail(http.StatusUnprocessableEntity, "Ngày thu là hôm nay hoặc trong 7 ngày trước.")
		return
	case weightErr != nil || math.IsNaN(weight) || weight <= 0 || weight > maxTicketKg:
		fail(http.StatusUnprocessableEntity, "Khối lượng là số kg lớn hơn 0 và không quá 100000.")
		return
	case !ValidCode(orchardCode):
		fail(http.StatusUnprocessableEntity, "Chọn một vườn đang canh tác của HTX.")
		return
	}
	orchard, found, err := s.store.GetOrchard(ctx, c.Htx, orchardCode)
	if err != nil {
		s.serverError(w, "get orchard", err)
		return
	}
	if !found || !orchard.Active {
		fail(http.StatusUnprocessableEntity, "Chọn một vườn đang canh tác của HTX.")
		return
	}
	ticket := Ticket{OrchardID: orchard.ID, OrchardCode: orchard.Code, HouseholdID: orchard.HouseholdID, Market: market, Grade: grade,
		HarvestedOn: harvested, WeightKg: weight, RecordedBySub: c.Sub}
	if code := r.Form.Get("cycle_code"); code != "" {
		cycles, err := s.store.ListCycles(ctx, c.Htx, orchard.ID)
		if err != nil {
			s.serverError(w, "list cycles", err)
			return
		}
		for _, cycle := range cycles {
			if cycle.CycleCode == code && cycle.Status != "CLOSED" {
				ticket.CycleID, ticket.CycleCode = cycle.ID, cycle.CycleCode
			}
		}
		if ticket.CycleID == "" {
			fail(http.StatusUnprocessableEntity, "Đợt hoa phải là một đợt chưa đóng của vườn này.")
			return
		}
	}
	if ok, err := s.knownMarketAndGrade(r, c, market, grade); err != nil {
		s.serverError(w, "read catalogue", err)
		return
	} else if !ok {
		fail(http.StatusUnprocessableEntity, "Chọn thị trường đang dùng và loại quả có trong danh mục của HTX.")
		return
	}
	_, err = s.store.CreateTicket(ctx, c.Htx, ticket, func(facts IntakeFacts) error {
		if block := CheckPHI(market, harvested, facts.Sprays); block != nil {
			return block.gateError(orchard.Code, market)
		}
		if !facts.HasPrice {
			return &GateError{Status: http.StatusConflict, Reason: "no_price",
				Message: "Chưa công bố giá ngày " + harvested.Format("02/01/2006") + " cho loại " + grade + ", thị trường " + market + ". Hãy công bố giá ở mục Bảng giá trước khi cân."}
		}
		return nil
	})
	var gate *GateError
	switch {
	case errors.As(err, &gate):
		s.intakePage(w, r, c, today, gate.Status, gate.Message, true)
		return
	case errors.Is(err, errNotFound):
		fail(http.StatusUnprocessableEntity, "Chọn một vườn đang canh tác của HTX.")
		return
	case err != nil:
		s.serverError(w, "create ticket", err)
		return
	}
	s.sendEvents(ctx, c.Htx)
	s.redirect(w, r, "/intake/tickets?day="+harvested.Format(dateLayout))
}

// knownMarketAndGrade reports whether the market is an active market and the grade a grade of the cooperative.
func (s *Server) knownMarketAndGrade(r *http.Request, c Claims, market, grade string) (bool, error) {
	markets, err := s.store.ListMarkets(r.Context(), c.Htx)
	if err != nil {
		return false, err
	}
	grades, err := s.store.ListGrades(r.Context(), c.Htx)
	if err != nil {
		return false, err
	}
	marketOK, gradeOK := false, false
	for _, m := range markets {
		marketOK = marketOK || (m.Code == market && m.Active)
	}
	for _, g := range grades {
		gradeOK = gradeOK || g.Code == grade
	}
	return marketOK && gradeOK, nil
}

// voidTicket cancels a ticket with a reason. The ticket stays in the list, marked, and counts for nothing.
func (s *Server) voidTicket(w http.ResponseWriter, r *http.Request, c Claims) {
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	ticket, found, err := s.store.GetTicket(r.Context(), c.Htx, id)
	if err != nil {
		s.serverError(w, "get ticket", err)
		return
	}
	if !found {
		http.NotFound(w, r)
		return
	}
	const msgPacked = "Phiếu đã vào mẻ đóng gói nên không sửa hay hủy được nữa."
	if ticket.InBatch {
		s.intakePage(w, r, c, ticket.HarvestedOn, http.StatusConflict, msgPacked, true)
		return
	}
	reason := strings.TrimSpace(r.Form.Get("reason"))
	if reason == "" || utf8.RuneCountInString(reason) > maxVoidReasonLen {
		s.intakePage(w, r, c, ticket.HarvestedOn, http.StatusUnprocessableEntity, "Hủy phiếu cần lý do, tối đa 200 ký tự.", false)
		return
	}
	voided, err := s.store.VoidTicket(r.Context(), c.Htx, id, reason)
	if errors.Is(err, errTicketPacked) { // it went into a batch between the read and the void
		s.intakePage(w, r, c, ticket.HarvestedOn, http.StatusConflict, msgPacked, true)
		return
	}
	if err != nil {
		s.serverError(w, "void ticket", err)
		return
	}
	if !voided {
		s.intakePage(w, r, c, ticket.HarvestedOn, http.StatusConflict, "Phiếu này đã hủy rồi.", false)
		return
	}
	s.sendEvents(r.Context(), c.Htx)
	s.redirect(w, r, "/intake/tickets?day="+ticket.HarvestedOn.Format(dateLayout))
}
