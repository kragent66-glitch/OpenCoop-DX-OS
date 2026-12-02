// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"sort"
	"time"
)

// The in-memory IntakeStore of the tests, on the same fakeStore. It reads the sprays for the gate the way the SQL of
// the real store does: lines no other line corrects, of the orchard, in the window, with the market's interval.

type fakeIntake struct {
	pesticides map[string][]Pesticide // htx -> products
	logs       map[string][]CultivationLog
	grades     map[string][]Grade
	prices     map[string]map[string]int64 // htx -> "<day>/<market>/<grade>"
	tickets    map[string][]Ticket
	lockedFor  []string // the orchards CreateTicket and AddLog locked, in order
}

func (s *fakeStore) intake() *fakeIntake {
	if s.in == nil {
		s.in = &fakeIntake{pesticides: map[string][]Pesticide{}, logs: map[string][]CultivationLog{}, grades: map[string][]Grade{},
			prices: map[string]map[string]int64{}, tickets: map[string][]Ticket{}}
	}
	return s.in
}

func (s *fakeStore) ListPesticides(_ context.Context, htx string) ([]Pesticide, error) {
	out := append([]Pesticide(nil), s.intake().pesticides[htx]...)
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func (s *fakeStore) SavePesticide(_ context.Context, htx string, p Pesticide) error {
	in := s.intake()
	for i, old := range in.pesticides[htx] {
		if old.Name == p.Name {
			p.ID, p.PHIs = old.ID, old.PHIs
			in.pesticides[htx][i] = p
			return nil
		}
	}
	p.ID, p.PHIs = s.id(), map[string]int{}
	in.pesticides[htx] = append(in.pesticides[htx], p)
	return nil
}

func (s *fakeStore) SetPHI(_ context.Context, htx, id, market string, days int) error {
	for _, p := range s.intake().pesticides[htx] {
		if p.ID == id {
			p.PHIs[market] = days
		}
	}
	return nil
}

func (s *fakeStore) isLogCorrected(htx, id string) bool {
	for _, l := range s.intake().logs[htx] {
		if l.CorrectsID == id {
			return true
		}
	}
	return false
}

func (s *fakeStore) decorateLog(htx string, l CultivationLog) CultivationLog {
	for _, o := range s.orchards[htx] {
		if o.ID == l.OrchardID {
			l.OrchardCode = o.Code
		}
	}
	for _, p := range s.intake().pesticides[htx] {
		if p.ID == l.PesticideID {
			l.PesticideName = p.Name
		}
	}
	l.Corrected = s.isLogCorrected(htx, l.ID)
	return l
}

func (s *fakeStore) ListLogs(_ context.Context, htx, orchardID string, limit int) ([]CultivationLog, error) {
	var out []CultivationLog
	for _, l := range s.intake().logs[htx] {
		if orchardID == "" || l.OrchardID == orchardID {
			out = append(out, s.decorateLog(htx, l))
		}
	}
	return out, nil
}

func (s *fakeStore) GetLog(_ context.Context, htx, id string) (CultivationLog, bool, error) {
	for _, l := range s.intake().logs[htx] {
		if l.ID == id {
			return s.decorateLog(htx, l), true, nil
		}
	}
	return CultivationLog{}, false, nil
}

func (s *fakeStore) activeOrchard(htx, id string) bool {
	for _, o := range s.orchards[htx] {
		if o.ID == id {
			return o.Active
		}
	}
	return false
}

func (s *fakeStore) AddLog(_ context.Context, htx string, l CultivationLog) error {
	in := s.intake()
	in.lockedFor = append(in.lockedFor, l.OrchardID)
	if !s.activeOrchard(htx, l.OrchardID) {
		return errNotFound
	}
	if l.CorrectsID != "" && s.isLogCorrected(htx, l.CorrectsID) {
		return errAlreadyCorrected // the unique index of the real table
	}
	l.ID = s.id()
	in.logs[htx] = append(in.logs[htx], l)
	return nil
}

func (s *fakeStore) ListGrades(_ context.Context, htx string) ([]Grade, error) {
	return append([]Grade(nil), s.intake().grades[htx]...), nil
}

func (s *fakeStore) SaveGrade(_ context.Context, htx string, g Grade) error {
	in := s.intake()
	for i, old := range in.grades[htx] {
		if old.Code == g.Code {
			in.grades[htx][i] = g
			return nil
		}
	}
	in.grades[htx] = append(in.grades[htx], g)
	return nil
}

func priceKey(day time.Time, market, grade string) string {
	return day.Format(dateLayout) + "/" + market + "/" + grade
}

func (s *fakeStore) ListPrices(_ context.Context, htx string, day time.Time) ([]Price, error) {
	var out []Price
	for _, m := range s.markets[htx] {
		for _, g := range s.intake().grades[htx] {
			if price, ok := s.intake().prices[htx][priceKey(day, m.Code, g.Code)]; ok {
				out = append(out, Price{Date: day, Market: m.Code, Grade: g.Code, PriceVND: price})
			}
		}
	}
	return out, nil
}

func (s *fakeStore) SavePrice(_ context.Context, htx string, p Price) error {
	in := s.intake()
	if in.prices[htx] == nil {
		in.prices[htx] = map[string]int64{}
	}
	in.prices[htx][priceKey(p.Date, p.Market, p.Grade)] = p.PriceVND
	return nil
}

// sprayFacts is the fake of sqlSprayFacts.
func (s *fakeStore) sprayFacts(htx, orchardID, market string, harvestOn time.Time) []SprayFact {
	var out []SprayFact
	from := harvestOn.AddDate(0, 0, -365)
	for _, l := range s.intake().logs[htx] {
		if l.OrchardID != orchardID || l.Activity != "SPRAY" || l.PerformedOn.After(harvestOn) || l.PerformedOn.Before(from) || s.isLogCorrected(htx, l.ID) {
			continue
		}
		for _, p := range s.intake().pesticides[htx] {
			if p.ID != l.PesticideID {
				continue
			}
			fact := SprayFact{Pesticide: p.Name, PerformedOn: l.PerformedOn, BannedMarkets: p.BannedMarkets}
			if days, ok := p.PHIs[market]; ok {
				fact.PHIDays = &days
			}
			out = append(out, fact)
		}
	}
	return out
}

func (s *fakeStore) CreateTicket(_ context.Context, htx string, t Ticket, gate func(IntakeFacts) error) (Ticket, error) {
	in := s.intake()
	in.lockedFor = append(in.lockedFor, t.OrchardID)
	if !s.activeOrchard(htx, t.OrchardID) {
		return Ticket{}, errNotFound
	}
	facts := IntakeFacts{Sprays: s.sprayFacts(htx, t.OrchardID, t.Market, t.HarvestedOn)}
	facts.PriceVND, facts.HasPrice = in.prices[htx][priceKey(t.HarvestedOn, t.Market, t.Grade)]
	if err := gate(facts); err != nil {
		return Ticket{}, err
	}
	t.ID, t.UnitPriceVND = s.id(), facts.PriceVND
	t.AmountVND = amountOf(t.WeightKg, t.UnitPriceVND)
	t.PHIVerifiedAt, t.CreatedAt = testNow, testNow
	in.tickets[htx] = append(in.tickets[htx], t)
	s.enqueue(htx, topicIntakeConfirmed, "ticket:"+t.ID+":confirmed", intakeConfirmedPayload(t))
	return t, s.fail("CreateTicket")
}

func (s *fakeStore) ListTickets(_ context.Context, htx string, day time.Time, limit int) ([]Ticket, error) {
	var out []Ticket
	for _, t := range s.ticketsWithBatch(htx) {
		if t.HarvestedOn.Equal(day) {
			out = append(out, t)
		}
	}
	return out, nil
}

func (s *fakeStore) GetTicket(_ context.Context, htx, id string) (Ticket, bool, error) {
	for _, t := range s.ticketsWithBatch(htx) {
		if t.ID == id {
			return t, true, nil
		}
	}
	return Ticket{}, false, nil
}

func (s *fakeStore) VoidTicket(_ context.Context, htx, id, reason string) (bool, error) {
	for i, t := range s.intake().tickets[htx] {
		if _, packed := s.packing().members[htx][id]; t.ID == id && packed {
			return false, errTicketPacked // the trigger of the real table
		}
		if t.ID == id && !t.Voided {
			s.in.tickets[htx][i].Voided, s.in.tickets[htx][i].VoidReason = true, reason
			s.enqueue(htx, topicIntakeVoided, "ticket:"+id+":voided", map[string]any{"ticket_id": id})
			return true, nil
		}
	}
	return false, nil
}

func (s *fakeStore) IntakeTotals(_ context.Context, htx string, day time.Time) (int, float64, error) {
	count, kg := 0, 0.0
	for _, t := range s.intake().tickets[htx] {
		if t.HarvestedOn.Equal(day) && !t.Voided {
			count++
			kg += t.WeightKg
		}
	}
	return count, kg, nil
}

func (s *fakeStore) IntakeWeight(_ context.Context, htx string, from, to time.Time) (*float64, error) {
	var kg *float64
	for _, t := range s.intake().tickets[htx] {
		if d := t.HarvestedOn.Format(dateLayout); !t.Voided && d >= from.Format(dateLayout) && d < to.Format(dateLayout) {
			if kg == nil {
				kg = new(float64)
			}
			*kg += t.WeightKg
		}
	}
	return kg, nil
}
