// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http/httptest"
	"net/url"
	"os"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeStore keeps everything in memory, keyed by cooperative like the real tables.
type fakeStore struct {
	ponds    map[string]map[string]Pond // htx -> code -> pond
	feedings map[string][]Feeding
	harvests map[string][]Harvest
	canals   map[string]map[string]CanalRoute
	plans    map[string][]CropPlan
	hatch    map[string]map[string]Hatchery
	certs    map[string][]QuarantineCert
	batches  map[string][]SeedBatch
	drugs    map[string]map[string]Drug
	events   map[string][]PondEvent
	incid    map[string][]Incident
	advis    map[string][]Advisory
	sched    map[string][]HarvestSchedule
	rfqs     map[string][]LotRFQ
	rfqItems map[string]map[string][]string // htx -> rfq -> schedule ids
	quotes   map[string][]BuyerQuote
	tickets  map[string][]WeighTicket
	nextID   int
	failOn   string // a method name that fails
}

func newFakeStore() *fakeStore {
	return &fakeStore{ponds: map[string]map[string]Pond{}, feedings: map[string][]Feeding{}, harvests: map[string][]Harvest{},
		canals: map[string]map[string]CanalRoute{}, plans: map[string][]CropPlan{}, hatch: map[string]map[string]Hatchery{},
		certs: map[string][]QuarantineCert{}, batches: map[string][]SeedBatch{}, drugs: map[string]map[string]Drug{},
		events: map[string][]PondEvent{}, incid: map[string][]Incident{}, advis: map[string][]Advisory{},
		sched: map[string][]HarvestSchedule{}, rfqs: map[string][]LotRFQ{}, rfqItems: map[string]map[string][]string{},
		quotes: map[string][]BuyerQuote{}, tickets: map[string][]WeighTicket{}}
}

func (s *fakeStore) fail(method string) error {
	if s.failOn == method {
		return errors.New("store failure")
	}
	return nil
}

func (s *fakeStore) ListPonds(_ context.Context, htx string) ([]Pond, error) {
	var out []Pond
	for _, p := range s.ponds[htx] {
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Code < out[j].Code })
	return out, s.fail("ListPonds")
}

func (s *fakeStore) GetPond(_ context.Context, htx, code string) (Pond, bool, error) {
	p, ok := s.ponds[htx][code]
	return p, ok, s.fail("GetPond")
}

func (s *fakeStore) SavePond(_ context.Context, htx string, p Pond) error {
	if s.ponds[htx] == nil {
		s.ponds[htx] = map[string]Pond{}
	}
	p.Active = true
	if p.FarmingMode == "" {
		p.FarmingMode = ModeIntensive
	}
	if old, ok := s.ponds[htx][p.Code]; ok { // the real upsert never writes these two
		p.DiseaseLock, p.WithdrawalUntil = old.DiseaseLock, old.WithdrawalUntil
	}
	s.ponds[htx][p.Code] = p
	return s.fail("SavePond")
}

func (s *fakeStore) DeactivatePond(_ context.Context, htx, code string) error {
	if p, ok := s.ponds[htx][code]; ok {
		p.Active = false
		s.ponds[htx][code] = p
	}
	return nil
}

func (s *fakeStore) ListFeedings(_ context.Context, htx, pondCode string, limit int) ([]Feeding, error) {
	var out []Feeding
	for _, f := range s.feedings[htx] {
		if pondCode == "" || f.PondCode == pondCode {
			f.Corrected = s.isCorrected(htx, f.ID)
			out = append(out, f)
		}
	}
	return out, s.fail("ListFeedings")
}

func (s *fakeStore) isCorrected(htx, id string) bool {
	for _, f := range s.feedings[htx] {
		if f.CorrectsID == id {
			return true
		}
	}
	return false
}

func (s *fakeStore) GetFeeding(_ context.Context, htx, id string) (Feeding, bool, error) {
	for _, f := range s.feedings[htx] {
		if f.ID == id {
			f.Corrected = s.isCorrected(htx, id)
			return f, true, nil
		}
	}
	return Feeding{}, false, nil
}

func (s *fakeStore) AddFeeding(_ context.Context, htx string, f Feeding) error {
	if f.CorrectsID != "" && s.isCorrected(htx, f.CorrectsID) {
		return errAlreadyCorrected // the unique index of the real table
	}
	s.nextID++
	f.ID = fmt.Sprintf("00000000-0000-0000-0000-%012d", s.nextID)
	s.feedings[htx] = append(s.feedings[htx], f)
	return s.fail("AddFeeding")
}

func (s *fakeStore) UpdateFeeding(_ context.Context, htx string, upd Feeding) (bool, error) {
	for i, f := range s.feedings[htx] {
		if f.ID == upd.ID {
			f.FedOn, f.Feed, f.AmountKg, f.Note = upd.FedOn, upd.Feed, upd.AmountKg, upd.Note
			s.feedings[htx][i] = f
			return true, nil
		}
	}
	return false, nil
}

func (s *fakeStore) LotFeedings(_ context.Context, htx, pondCode string, from, to time.Time) ([]Feeding, error) {
	var out []Feeding
	for _, f := range s.feedings[htx] {
		if f.PondCode == pondCode && !f.FedOn.Before(from) && !f.FedOn.After(to) && !s.isCorrected(htx, f.ID) {
			out = append(out, f) // like the real query, the lines keep their writer: the page must not show it
		}
	}
	return out, nil
}

func (s *fakeStore) ListHarvests(_ context.Context, htx string, limit int) ([]Harvest, error) {
	return append([]Harvest(nil), s.harvests[htx]...), s.fail("ListHarvests")
}

func (s *fakeStore) GetHarvest(_ context.Context, htx, lot string) (Harvest, bool, error) {
	for _, h := range s.harvests[htx] {
		if h.LotCode == lot {
			return h, true, nil
		}
	}
	return Harvest{}, false, nil
}

func (s *fakeStore) CreateHarvest(_ context.Context, htx string, h Harvest, record func(Harvest) error) (Harvest, error) {
	if h.RfqID != "" {
		for _, other := range s.harvests[htx] {
			if other.RfqID == h.RfqID && other.PondCode == h.PondCode {
				return Harvest{}, errors.New("unique violation: one lot per joint lot and pond")
			}
		}
	}
	n := 0
	for _, other := range s.harvests[htx] {
		if other.HarvestedOn.Equal(h.HarvestedOn) {
			n++
		}
	}
	h.LotCode = LotCode(htx, h.HarvestedOn, n+1)
	if err := record(h); err != nil { // like the transaction: nothing is kept when record fails
		return Harvest{}, err
	}
	s.harvests[htx] = append(s.harvests[htx], h)
	return h, s.fail("CreateHarvest")
}

func (s *fakeStore) HarvestTotals(_ context.Context, htx string, from, to time.Time) (int, float64, error) {
	lots, kg := 0, 0.0
	for _, h := range s.harvests[htx] {
		if !h.HarvestedOn.Before(from) && h.HarvestedOn.Before(to) {
			lots++
			kg += h.WeightKg
		}
	}
	return lots, kg, nil
}

func (s *fakeStore) HasData(_ context.Context, htx string) (bool, error) {
	return len(s.feedings[htx])+len(s.harvests[htx]) > 0, nil
}

func (s *fakeStore) ListCanals(_ context.Context, htx string) ([]CanalRoute, error) {
	var out []CanalRoute
	for _, c := range s.canals[htx] {
		out = append(out, c)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Code < out[j].Code })
	return out, s.fail("ListCanals")
}

func (s *fakeStore) GetCanal(_ context.Context, htx, code string) (CanalRoute, bool, error) {
	c, ok := s.canals[htx][code]
	return c, ok, s.fail("GetCanal")
}

func (s *fakeStore) SaveCanal(_ context.Context, htx string, c CanalRoute) error {
	if s.canals[htx] == nil {
		s.canals[htx] = map[string]CanalRoute{}
	}
	s.canals[htx][c.Code] = c
	return s.fail("SaveCanal")
}

func (s *fakeStore) ListPlans(_ context.Context, htx, season string, limit int) ([]CropPlan, error) {
	var out []CropPlan
	for _, p := range s.plans[htx] {
		if season == "" || p.SeasonCode == season {
			pond := s.ponds[htx][p.PondCode]
			p.CanalCode, p.FarmingMode = pond.CanalCode, pond.FarmingMode
			out = append(out, p)
		}
	}
	return out, s.fail("ListPlans")
}

// CreatePlan follows the real one: no canal is errNoCanal, an overlapping PLANNED plan on the canal is a clash.
func (s *fakeStore) CreatePlan(_ context.Context, htx string, p CropPlan) (string, *PlanClash, error) {
	if err := s.fail("CreatePlan"); err != nil {
		return "", nil, err
	}
	pond, ok := s.ponds[htx][p.PondCode]
	if !ok || pond.CanalCode == "" {
		return "", nil, errNoCanal
	}
	for _, other := range s.plans[htx] {
		if s.ponds[htx][other.PondCode].CanalCode == pond.CanalCode && other.Status == PlanPlanned &&
			!other.IntakeFrom.After(p.IntakeTo) && !p.IntakeFrom.After(other.IntakeTo) {
			return "", &PlanClash{PondCode: other.PondCode, IntakeFrom: other.IntakeFrom, IntakeTo: other.IntakeTo}, nil
		}
	}
	s.nextID++
	p.ID = fmt.Sprintf("00000000-0000-0000-0000-%012d", s.nextID)
	p.Status = PlanPlanned
	s.plans[htx] = append(s.plans[htx], p)
	return p.ID, nil, nil
}

func (s *fakeStore) CancelPlan(_ context.Context, htx, id string) (bool, error) {
	for i, p := range s.plans[htx] {
		if p.ID == id && p.Status == PlanPlanned {
			s.plans[htx][i].Status = PlanCancelled
			return true, nil
		}
	}
	return false, s.fail("CancelPlan")
}

func (s *fakeStore) OpenPlans(_ context.Context, htx, pondCode string, from time.Time) (int, error) {
	n := 0
	for _, p := range s.plans[htx] {
		if p.PondCode == pondCode && p.Status == PlanPlanned && !p.IntakeTo.Before(from) {
			n++
		}
	}
	return n, s.fail("OpenPlans")
}

func (s *fakeStore) SeasonDemands(_ context.Context, htx string) ([]SeasonDemand, error) {
	bySeason := map[string]*SeasonDemand{}
	ponds := map[string]map[string]bool{}
	var order []string
	for _, p := range s.plans[htx] {
		if p.Status != PlanPlanned {
			continue
		}
		d := bySeason[p.SeasonCode]
		if d == nil {
			d = &SeasonDemand{SeasonCode: p.SeasonCode, FirstStockOn: p.StockOn}
			bySeason[p.SeasonCode], ponds[p.SeasonCode] = d, map[string]bool{}
			order = append(order, p.SeasonCode)
		}
		d.SeedQuantity += int64(p.SeedQuantity)
		ponds[p.SeasonCode][p.PondCode] = true
		d.Ponds = len(ponds[p.SeasonCode])
		if p.StockOn.Before(d.FirstStockOn) {
			d.FirstStockOn = p.StockOn
		}
	}
	var out []SeasonDemand
	for _, season := range order {
		out = append(out, *bySeason[season])
	}
	return out, s.fail("SeasonDemands")
}

func (s *fakeStore) ListHatcheries(_ context.Context, htx string) ([]Hatchery, error) {
	var out []Hatchery
	for _, h := range s.hatch[htx] {
		out = append(out, h)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Code < out[j].Code })
	return out, s.fail("ListHatcheries")
}

func (s *fakeStore) GetHatchery(_ context.Context, htx, code string) (Hatchery, bool, error) {
	h, ok := s.hatch[htx][code]
	return h, ok, s.fail("GetHatchery")
}

func (s *fakeStore) SaveHatchery(_ context.Context, htx string, h Hatchery) error {
	if s.hatch[htx] == nil {
		s.hatch[htx] = map[string]Hatchery{}
	}
	s.hatch[htx][h.Code] = h
	return s.fail("SaveHatchery")
}

func (s *fakeStore) HatcheryScores(_ context.Context, htx string) ([]HatcheryScore, error) {
	by := map[string]*HatcheryScore{}
	sums := map[string]float64{}
	for _, b := range s.batches[htx] {
		sc := by[b.HatcheryCode]
		if sc == nil {
			sc = &HatcheryScore{Code: b.HatcheryCode}
			by[b.HatcheryCode] = sc
		}
		sc.Batches++
		if b.SurvivalPct != nil {
			sc.Scored++
			sums[b.HatcheryCode] += *b.SurvivalPct
		}
	}
	var out []HatcheryScore
	for code, sc := range by {
		if sc.Scored > 0 {
			avg := sums[code] / float64(sc.Scored)
			sc.AvgSurvival = &avg
		}
		out = append(out, *sc)
	}
	return out, s.fail("HatcheryScores")
}

func (s *fakeStore) AddCert(_ context.Context, htx string, c QuarantineCert) (string, error) {
	s.nextID++
	c.ID = fmt.Sprintf("00000000-0000-0000-0000-%012d", s.nextID)
	s.certs[htx] = append(s.certs[htx], c)
	return c.ID, s.fail("AddCert")
}

func (s *fakeStore) ListCerts(_ context.Context, htx string, limit int) ([]QuarantineCert, error) {
	return append([]QuarantineCert(nil), s.certs[htx]...), s.fail("ListCerts")
}

func (s *fakeStore) GetCert(_ context.Context, htx, id string) (QuarantineCert, bool, error) {
	for _, c := range s.certs[htx] {
		if c.ID == id {
			return c, true, nil
		}
	}
	return QuarantineCert{}, false, s.fail("GetCert")
}

func (s *fakeStore) CreateSeedBatch(_ context.Context, htx string, b SeedBatch) (string, error) {
	if err := s.fail("CreateSeedBatch"); err != nil {
		return "", err
	}
	s.nextID++
	b.ID = fmt.Sprintf("00000000-0000-0000-0000-%012d", s.nextID)
	for _, c := range s.certs[htx] {
		if c.ID == b.CertID {
			b.CertNo = c.CertNo
		}
	}
	s.batches[htx] = append(s.batches[htx], b)
	return b.ID, nil
}

func (s *fakeStore) ListSeedBatches(_ context.Context, htx string, limit int) ([]SeedBatch, error) {
	return append([]SeedBatch(nil), s.batches[htx]...), s.fail("ListSeedBatches")
}

func (s *fakeStore) SetSurvival(_ context.Context, htx, id string, pct float64) (bool, error) {
	for i, b := range s.batches[htx] {
		if b.ID == id {
			s.batches[htx][i].SurvivalPct = &pct
			return true, nil
		}
	}
	return false, s.fail("SetSurvival")
}

func (s *fakeStore) ListDrugs(_ context.Context, htx string) ([]Drug, error) {
	var out []Drug
	for _, d := range s.drugs[htx] {
		out = append(out, d)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Code < out[j].Code })
	return out, s.fail("ListDrugs")
}

func (s *fakeStore) GetDrug(_ context.Context, htx, code string) (Drug, bool, error) {
	d, ok := s.drugs[htx][code]
	return d, ok, s.fail("GetDrug")
}

func (s *fakeStore) SaveDrug(_ context.Context, htx string, d Drug) error {
	if s.drugs[htx] == nil {
		s.drugs[htx] = map[string]Drug{}
	}
	s.drugs[htx][d.Code] = d
	return s.fail("SaveDrug")
}

func (s *fakeStore) eventCorrected(htx, id string) bool {
	for _, e := range s.events[htx] {
		if e.CorrectsID == id {
			return true
		}
	}
	return false
}

// AddPondEvent follows the real one: one correction per line, and withdrawal_until is set again from the DRUG lines
// that are not corrected.
func (s *fakeStore) AddPondEvent(_ context.Context, htx string, e PondEvent) error {
	if err := s.fail("AddPondEvent"); err != nil {
		return err
	}
	if e.CorrectsID != "" && s.eventCorrected(htx, e.CorrectsID) {
		return errAlreadyCorrected
	}
	s.nextID++
	e.ID = fmt.Sprintf("00000000-0000-0000-0000-%012d", s.nextID)
	s.events[htx] = append(s.events[htx], e)
	var until *time.Time
	for _, x := range s.events[htx] {
		if x.PondCode == e.PondCode && x.Kind == EventDrug && !s.eventCorrected(htx, x.ID) {
			end := x.EventOn.AddDate(0, 0, x.WithdrawalDays)
			if until == nil || end.After(*until) {
				until = &end
			}
		}
	}
	p := s.ponds[htx][e.PondCode]
	p.WithdrawalUntil = until
	s.ponds[htx][e.PondCode] = p
	return nil
}

func (s *fakeStore) ListPondEvents(_ context.Context, htx, pondCode string, limit int) ([]PondEvent, error) {
	var out []PondEvent
	for _, e := range s.events[htx] {
		if pondCode == "" || e.PondCode == pondCode {
			e.Corrected = s.eventCorrected(htx, e.ID)
			out = append(out, e)
		}
	}
	return out, s.fail("ListPondEvents")
}

func (s *fakeStore) GetPondEvent(_ context.Context, htx, id string) (PondEvent, bool, error) {
	for _, e := range s.events[htx] {
		if e.ID == id {
			e.Corrected = s.eventCorrected(htx, id)
			return e, true, nil
		}
	}
	return PondEvent{}, false, s.fail("GetPondEvent")
}

func (s *fakeStore) CreateIncident(_ context.Context, htx string, inc Incident) (string, error) {
	if err := s.fail("CreateIncident"); err != nil {
		return "", err
	}
	s.nextID++
	inc.ID = fmt.Sprintf("00000000-0000-0000-0000-%012d", s.nextID)
	inc.Status = "OPEN"
	s.incid[htx] = append(s.incid[htx], inc)
	p := s.ponds[htx][inc.PondCode]
	p.DiseaseLock = true
	s.ponds[htx][inc.PondCode] = p
	return inc.ID, nil
}

func (s *fakeStore) ListIncidents(_ context.Context, htx string, limit int) ([]Incident, error) {
	return append([]Incident(nil), s.incid[htx]...), s.fail("ListIncidents")
}

func (s *fakeStore) GetIncident(_ context.Context, htx, id string) (Incident, bool, error) {
	for _, i := range s.incid[htx] {
		if i.ID == id {
			return i, true, nil
		}
	}
	return Incident{}, false, s.fail("GetIncident")
}

func (s *fakeStore) CloseIncident(_ context.Context, htx, id, closedBy string, on time.Time) (bool, error) {
	for n, i := range s.incid[htx] {
		if i.ID == id && i.Status == "OPEN" {
			s.incid[htx][n].Status, s.incid[htx][n].ClosedByName, s.incid[htx][n].ClosedOn = "CLOSED", closedBy, &on
			open := false
			for _, other := range s.incid[htx] {
				open = open || (other.PondCode == i.PondCode && other.Status == "OPEN")
			}
			p := s.ponds[htx][i.PondCode]
			p.DiseaseLock = open
			s.ponds[htx][i.PondCode] = p
			return true, nil
		}
	}
	return false, s.fail("CloseIncident")
}

func (s *fakeStore) AddAdvisory(_ context.Context, htx string, a Advisory) error {
	if err := s.fail("AddAdvisory"); err != nil {
		return err
	}
	s.advis[htx] = append(s.advis[htx], a)
	c := s.canals[htx][a.CanalCode]
	c.IntakeStatus = a.IntakeStatus
	s.canals[htx][a.CanalCode] = c
	return nil
}

func (s *fakeStore) ListAdvisories(_ context.Context, htx string, limit int) ([]Advisory, error) {
	return append([]Advisory(nil), s.advis[htx]...), s.fail("ListAdvisories")
}

func (s *fakeStore) newID() string {
	s.nextID++
	return fmt.Sprintf("00000000-0000-0000-0000-%012d", s.nextID)
}

func (s *fakeStore) CreateSchedule(_ context.Context, htx string, sc HarvestSchedule) (string, error) {
	if err := s.fail("CreateSchedule"); err != nil {
		return "", err
	}
	sc.ID, sc.Status = s.newID(), "PLANNED"
	s.sched[htx] = append(s.sched[htx], sc)
	return sc.ID, nil
}

func (s *fakeStore) ListSchedules(_ context.Context, htx string, limit int) ([]HarvestSchedule, error) {
	out := append([]HarvestSchedule(nil), s.sched[htx]...)
	for i := range out {
		for rfq, ids := range s.rfqItems[htx] {
			for _, id := range ids {
				if id == out[i].ID {
					out[i].RfqID = rfq
				}
			}
		}
	}
	return out, s.fail("ListSchedules")
}

func (s *fakeStore) setSchedule(htx, id, from, to string) bool {
	for i, sc := range s.sched[htx] {
		if sc.ID == id && (from == "" || sc.Status == from) {
			s.sched[htx][i].Status = to
			return true
		}
	}
	return false
}

func (s *fakeStore) CancelSchedule(_ context.Context, htx, id string) (bool, error) {
	return s.setSchedule(htx, id, "PLANNED", "CANCELLED"), s.fail("CancelSchedule")
}

func (s *fakeStore) CreateRFQ(_ context.Context, htx string, rfq LotRFQ, ids []string) (string, error) {
	for _, id := range ids {
		for _, sc := range s.sched[htx] {
			if p := s.ponds[htx][sc.PondCode]; sc.ID == id && inWithdrawal(p, rfq.HarvestOn) {
				return "", &redLockError{Pond: p.Code, Until: *p.WithdrawalUntil}
			}
		}
	}
	for _, id := range ids {
		ok := false
		for _, sc := range s.sched[htx] {
			ok = ok || (sc.ID == id && sc.Status == "PLANNED")
		}
		if !ok {
			return "", errScheduleTaken
		}
	}
	rfq.ID, rfq.Status = s.newID(), "OPEN"
	s.rfqs[htx] = append(s.rfqs[htx], rfq)
	if s.rfqItems[htx] == nil {
		s.rfqItems[htx] = map[string][]string{}
	}
	for _, id := range ids {
		s.setSchedule(htx, id, "PLANNED", "OFFERED")
	}
	s.rfqItems[htx][rfq.ID] = append([]string(nil), ids...)
	return rfq.ID, s.fail("CreateRFQ")
}

func (s *fakeStore) ListRFQs(_ context.Context, htx string, limit int) ([]LotRFQ, error) {
	return append([]LotRFQ(nil), s.rfqs[htx]...), s.fail("ListRFQs")
}

func (s *fakeStore) GetRFQ(_ context.Context, htx, id string) (LotRFQ, []HarvestSchedule, bool, error) {
	for _, r := range s.rfqs[htx] {
		if r.ID == id {
			var items []HarvestSchedule
			for _, sid := range s.rfqItems[htx][id] {
				for _, sc := range s.sched[htx] {
					if sc.ID == sid {
						sc.RfqID = id
						items = append(items, sc)
					}
				}
			}
			return r, items, true, nil
		}
	}
	return LotRFQ{}, nil, false, s.fail("GetRFQ")
}

func (s *fakeStore) AddQuote(_ context.Context, htx string, q BuyerQuote) error {
	q.ID = s.newID()
	s.quotes[htx] = append(s.quotes[htx], q)
	return s.fail("AddQuote")
}

func (s *fakeStore) ListQuotes(_ context.Context, htx, rfqID string) ([]BuyerQuote, error) {
	var out []BuyerQuote
	for _, q := range s.quotes[htx] {
		if q.RfqID == rfqID {
			out = append(out, q)
		}
	}
	return out, s.fail("ListQuotes")
}

func (s *fakeStore) setRFQ(htx, id, from string, change func(*LotRFQ)) bool {
	for i, r := range s.rfqs[htx] {
		if r.ID == id && r.Status == from {
			change(&s.rfqs[htx][i])
			return true
		}
	}
	return false
}

func (s *fakeStore) AwardRFQ(_ context.Context, htx, id, buyer string) (bool, error) {
	return s.setRFQ(htx, id, "OPEN", func(r *LotRFQ) { r.Status, r.AwardedBuyer = "AWARDED", buyer }), s.fail("AwardRFQ")
}

func (s *fakeStore) CloseRFQ(_ context.Context, htx, id string, on time.Time) (bool, error) {
	done := s.setRFQ(htx, id, "AWARDED", func(r *LotRFQ) { r.Status, r.ClosedOn = "CLOSED", &on })
	if done {
		for _, sid := range s.rfqItems[htx][id] {
			s.setSchedule(htx, sid, "", "SOLD")
		}
	}
	return done, s.fail("CloseRFQ")
}

func (s *fakeStore) AddTicket(_ context.Context, htx string, t WeighTicket) (string, error) {
	t.ID, t.Status = s.newID(), "OPEN"
	s.tickets[htx] = append(s.tickets[htx], t)
	return t.ID, s.fail("AddTicket")
}

func (s *fakeStore) ListTickets(_ context.Context, htx, rfqID string) ([]WeighTicket, error) {
	var out []WeighTicket
	for _, t := range s.tickets[htx] {
		if t.RfqID == rfqID {
			out = append(out, t)
		}
	}
	return out, s.fail("ListTickets")
}

func (s *fakeStore) findTicket(htx string, match func(WeighTicket) bool) (int, bool) {
	for i, t := range s.tickets[htx] {
		if match(t) {
			return i, true
		}
	}
	return 0, false
}

func (s *fakeStore) GetTicket(_ context.Context, htx, id string) (WeighTicket, bool, error) {
	i, ok := s.findTicket(htx, func(t WeighTicket) bool { return t.ID == id })
	if !ok {
		return WeighTicket{}, false, nil
	}
	return s.tickets[htx][i], true, nil
}

func (s *fakeStore) GetTicketByToken(_ context.Context, htx, token string) (WeighTicket, bool, error) {
	i, ok := s.findTicket(htx, func(t WeighTicket) bool { return t.BuyerToken == token })
	if !ok {
		return WeighTicket{}, false, nil
	}
	return s.tickets[htx][i], true, nil
}

func (s *fakeStore) ConfirmMember(_ context.Context, htx, id, by string, onBehalf bool, at time.Time) (bool, error) {
	i, ok := s.findTicket(htx, func(t WeighTicket) bool { return t.ID == id && t.Status == "OPEN" && t.MemberConfirmedAt == nil })
	if ok {
		t := &s.tickets[htx][i]
		t.MemberConfirmedAt, t.MemberConfirmedBy, t.MemberOnBehalf = &at, by, onBehalf
	}
	return ok, nil
}

func (s *fakeStore) ConfirmBuyer(_ context.Context, htx, token string, at time.Time) (bool, error) {
	i, ok := s.findTicket(htx, func(t WeighTicket) bool {
		return t.BuyerToken == token && t.Status == "OPEN" && t.BuyerConfirmedAt == nil
	})
	if ok {
		s.tickets[htx][i].BuyerConfirmedAt = &at
	}
	return ok, nil
}

func (s *fakeStore) VoidTicket(_ context.Context, htx, id string) (bool, error) {
	i, ok := s.findTicket(htx, func(t WeighTicket) bool {
		return t.ID == id && t.Status == "OPEN" && (t.MemberConfirmedAt == nil || t.BuyerConfirmedAt == nil)
	})
	if ok {
		s.tickets[htx][i].Status = "VOID"
	}
	return ok, nil
}

func (s *fakeStore) HasRFQHarvest(_ context.Context, htx, rfqID, pondCode string) (bool, error) {
	for _, h := range s.harvests[htx] {
		if h.RfqID == rfqID && h.PondCode == pondCode {
			return true, nil
		}
	}
	return false, s.fail("HasRFQHarvest")
}

// fakeCore records what the plugin asks of the core and answers from fields the test sets.
type fakeCore struct {
	registered       []string // "<mode>:<code>"
	retired          []string
	latest           map[string]Latest
	readings         map[string][]Reading // "<code>/<sensor>"
	audits           []fakeAudit
	auditResult      AuditResult
	notified         []fakeNotice
	readingCall      []Caller
	failAudit        error
	failNotify       error
	failEvents       error
	failLatest       error
	households       []Household // what Households answers
	failHouseholds   error
	householdRoles   []string // the role of each households call
	uploads          []fakeUpload
	fileStates       map[string]string // key -> pending, clean, quarantined
	failUpload       error
	failFileStatus   error
	fileContent      []byte
	fileType         string
	failDownload     error
	eventsCalls      []fakeAudit
	limits           []int           // the limit of each readings call
	failReads        map[string]bool // ponds whose readings fail
	delay            time.Duration   // every readings and latest call waits this long, or until its context ends
	hangAfter        int             // when set, readings calls after this many wait for their context to end
	calls            int
	trackConcurrency bool // measure how many readings calls run at once (each waits 20 ms)
	running, peak    int
	mu               sync.Mutex // the pond page and the worker call the core from several goroutines
}

// wait is a core that answers slowly.
func (c *fakeCore) wait(ctx context.Context) error {
	if c.delay == 0 {
		return nil
	}
	select {
	case <-time.After(c.delay):
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

type fakeAudit struct {
	who         Caller
	op, subject string
	details     map[string]any
}

type fakeNotice struct {
	who Caller
	n   Notification
}

func (c *fakeCore) RegisterPond(_ context.Context, who Caller, code, name string, areaM2 int) error {
	c.registered = append(c.registered, modeOf(who)+":"+code)
	return nil
}

func (c *fakeCore) RetirePond(_ context.Context, who Caller, code string) error {
	c.retired = append(c.retired, modeOf(who)+":"+code)
	return nil
}

func (c *fakeCore) LatestByPond(ctx context.Context, _ Caller) (map[string]Latest, error) {
	if err := c.wait(ctx); err != nil {
		return nil, err
	}
	return c.latest, c.failLatest
}

func (c *fakeCore) PondReadings(ctx context.Context, who Caller, code, sensor string, _ time.Time, limit int) ([]Reading, error) {
	c.mu.Lock()
	c.readingCall = append(c.readingCall, who)
	c.limits = append(c.limits, limit)
	failed := c.failReads[code]
	c.calls++
	hang := c.hangAfter > 0 && c.calls > c.hangAfter
	if c.trackConcurrency {
		c.running++
		c.peak = max(c.peak, c.running)
	}
	c.mu.Unlock()
	if c.trackConcurrency {
		time.Sleep(20 * time.Millisecond)
		defer func() { c.mu.Lock(); c.running--; c.mu.Unlock() }()
	}
	if hang {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	if err := c.wait(ctx); err != nil {
		return nil, err
	}
	if failed {
		return nil, errNoCore
	}
	return c.readings[code+"/"+sensor], nil
}

func (c *fakeCore) RecordAudit(_ context.Context, who Caller, op, subject string, details map[string]any) error {
	c.audits = append(c.audits, fakeAudit{who, op, subject, details})
	return c.failAudit
}

func (c *fakeCore) AuditEvents(_ context.Context, who Caller, subject string) (AuditResult, error) {
	c.eventsCalls = append(c.eventsCalls, fakeAudit{who: who, subject: subject})
	return c.auditResult, c.failEvents
}

func (c *fakeCore) Notify(_ context.Context, who Caller, n Notification) error {
	c.notified = append(c.notified, fakeNotice{who, n})
	return c.failNotify
}

func (c *fakeCore) Households(_ context.Context, authorization, role string) ([]Household, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.householdRoles = append(c.householdRoles, role)
	if authorization == "" {
		return nil, errors.New("no token")
	}
	return c.households, c.failHouseholds
}

type fakeUpload struct {
	who                   Caller
	filename, contentType string
	content               []byte
	key                   string
}

func (c *fakeCore) UploadFile(_ context.Context, who Caller, filename, contentType string, content []byte) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.failUpload != nil {
		return "", c.failUpload
	}
	key := fmt.Sprintf("apps/shrimp-farm/ST/00000000-0000-0000-0000-%012d/%s", len(c.uploads)+1, filename)
	c.uploads = append(c.uploads, fakeUpload{who, filename, contentType, content, key})
	return key, nil
}

func (c *fakeCore) FileStatus(_ context.Context, _ Caller, key string) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.failFileStatus != nil {
		return "", c.failFileStatus
	}
	if state, ok := c.fileStates[key]; ok {
		return state, nil
	}
	return "pending", nil
}

func (c *fakeCore) FileContent(_ context.Context, _ Caller, key string) ([]byte, string, error) {
	if c.failDownload != nil {
		return nil, "", c.failDownload
	}
	return c.fileContent, c.fileType, nil
}

func modeOf(who Caller) string {
	if who.Authorization != "" {
		return "user"
	}
	return "app"
}

// ---- helpers for the handler tests ----

var testNow = time.Date(2026, 11, 30, 3, 0, 0, 0, time.UTC) // 10:00 in Vietnam, 30 November 2026

func newTestServer(t *testing.T) (*Server, *fakeStore, *fakeCore) {
	t.Helper()
	store, core := newFakeStore(), &fakeCore{}
	server := NewServer(store, core, Config{Secret: testSecret, PublicBaseURL: "https://demo.example.org", Now: func() time.Time { return testNow }})
	return server, store, core
}

func jwt(claims map[string]any) string {
	payload, _ := json.Marshal(claims)
	return "x." + base64.RawURLEncoding.EncodeToString(payload) + ".y"
}

func userToken(sub, name, htx string, roles ...string) string {
	return "Bearer " + jwt(map[string]any{"sub": sub, "name": name, "htx_code": htx, "realm_access": map[string]any{"roles": roles}})
}

// do sends a request through the gateway guard; form (nil for none) is sent as a form post.
func do(server *Server, method, path, authorization string, form url.Values, extra ...string) *httptest.ResponseRecorder {
	if form == nil {
		return doBody(server, method, path, authorization, "", "", extra...)
	}
	return doBody(server, method, path, authorization, "application/x-www-form-urlencoded", form.Encode(), extra...)
}

// doBody sends a request with a raw body. Extra headers come in name, value pairs; an empty value removes the header.
func doBody(server *Server, method, path, authorization, contentType, body string, extra ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("X-Dxos-App-Gateway", testSecret)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if authorization != "" {
		req.Header.Set("Authorization", authorization)
	}
	for i := 0; i+1 < len(extra); i += 2 {
		if extra[i+1] == "" {
			req.Header.Del(extra[i])
		} else {
			req.Header.Set(extra[i], extra[i+1])
		}
	}
	rec := httptest.NewRecorder()
	server.Handler().ServeHTTP(rec, req)
	return rec
}

func mustStatus(t *testing.T, rec *httptest.ResponseRecorder, want int) {
	t.Helper()
	if rec.Code != want {
		t.Fatalf("status = %d, want %d; body: %s", rec.Code, want, rec.Body.String())
	}
}

func contains(t *testing.T, rec *httptest.ResponseRecorder, wants ...string) {
	t.Helper()
	for _, want := range wants {
		if !strings.Contains(rec.Body.String(), want) {
			t.Errorf("the page lacks %q; body: %s", want, rec.Body.String())
		}
	}
}

func lacks(t *testing.T, rec *httptest.ResponseRecorder, nots ...string) {
	t.Helper()
	for _, not := range nots {
		if strings.Contains(rec.Body.String(), not) {
			t.Errorf("the page must not contain %q", not)
		}
	}
}

func day(y int, m time.Month, d int) time.Time { return time.Date(y, m, d, 0, 0, 0, 0, time.UTC) }

var errNoCore = errors.New("the core did not answer")

func decodeJSON(t *testing.T, rec *httptest.ResponseRecorder, out any) {
	t.Helper()
	if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
		t.Fatalf("not JSON: %v; body: %s", err, rec.Body.String())
	}
}

// actionRequest posts a JSON body to the action route as the web's executor does for an approved proposal.
func actionRequest(server *Server, body, role, htx string) *httptest.ResponseRecorder {
	return doBody(server, "POST", "/agent/actions/notify-low-oxygen", actorToken, "application/json", body,
		"X-Dxos-Acting-Sub", "u9", "X-Dxos-Acting-Role", role, "X-Dxos-Acting-Htx", htx)
}

// The handlers log what failed; the tests that make them fail should not print it.
func TestMain(m *testing.M) {
	log.SetOutput(io.Discard)
	os.Exit(m.Run())
}
