// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
)

// The in-memory PackingStore of the tests, on the same fakeStore.

type fakePacking struct {
	settings map[string]Settings
	batches  map[string][]Batch
	members  map[string]map[string]string // htx -> ticket id -> batch id
	lots     map[string][]ExportLot
	counters map[string]int // "<htx>/<day>"
}

func (s *fakeStore) packing() *fakePacking {
	if s.pk == nil {
		s.pk = &fakePacking{settings: map[string]Settings{}, batches: map[string][]Batch{}, members: map[string]map[string]string{},
			lots: map[string][]ExportLot{}, counters: map[string]int{}}
	}
	return s.pk
}

func (s *fakeStore) GetSettings(_ context.Context, htx string) (Settings, error) {
	if settings, ok := s.packing().settings[htx]; ok {
		return settings, nil
	}
	return Settings{ShrinkageThresholdPct: defaultShrinkagePct}, nil
}

func (s *fakeStore) SaveSettings(_ context.Context, htx string, settings Settings) error {
	s.packing().settings[htx] = settings
	return nil
}

func (s *fakeStore) ticketsWithBatch(htx string) []Ticket {
	var out []Ticket
	for _, t := range s.intake().tickets[htx] {
		_, t.InBatch = s.packing().members[htx][t.ID]
		for _, o := range s.orchards[htx] {
			if o.ID == t.OrchardID {
				t.OrchardCode = o.Code
			}
		}
		out = append(out, t)
	}
	return out
}

func (s *fakeStore) OpenTickets(_ context.Context, htx string, limit int) ([]Ticket, error) {
	var out []Ticket
	for _, t := range s.ticketsWithBatch(htx) {
		if !t.Voided && !t.InBatch {
			out = append(out, t)
		}
	}
	return out, nil
}

func (s *fakeStore) CreateBatch(_ context.Context, htx string, ids []string, gate func([]Ticket, map[string]bool, Settings) (Batch, error)) (Batch, error) {
	pk := s.packing()
	all := map[string]Ticket{}
	for _, t := range s.ticketsWithBatch(htx) {
		all[t.ID] = t
	}
	var tickets []Ticket
	packed := map[string]bool{}
	for _, id := range ids {
		t, ok := all[id]
		if !ok {
			return Batch{}, errNotFound
		}
		tickets = append(tickets, t)
		if t.InBatch {
			packed[id] = true
		}
	}
	settings, _ := s.GetSettings(context.Background(), htx)
	b, err := gate(tickets, packed, settings)
	if err != nil {
		return Batch{}, err
	}
	b.ID, b.CreatedAt, b.TicketCount = s.id(), testNow, len(ids)
	if pk.members[htx] == nil {
		pk.members[htx] = map[string]string{}
	}
	for _, id := range ids {
		pk.members[htx][id] = b.ID
	}
	pk.batches[htx] = append(pk.batches[htx], b)
	return b, nil
}

func (s *fakeStore) ListBatches(_ context.Context, htx string, limit int) ([]Batch, error) {
	var out []Batch
	for _, b := range s.packing().batches[htx] {
		for _, l := range s.packing().lots[htx] {
			if l.BatchID == b.ID {
				b.LotCode = l.LotCode
			}
		}
		for _, f := range s.facilities[htx] {
			if f.ID == b.FacilityID {
				b.FacilityCode = f.Code
			}
		}
		out = append(out, b)
	}
	return out, nil
}

// lotFacts is the fake of the real store's reads for the PUC & PHC gate.
func (s *fakeStore) lotFacts(htx, batchID string) (LotFacts, Batch, bool) {
	pk := s.packing()
	for _, b := range pk.batches[htx] {
		if b.ID != batchID {
			continue
		}
		facts := LotFacts{Market: s.markets[htx][b.Market], KgOut: b.KgOut, PackedOn: b.PackedOn}
		for _, l := range pk.lots[htx] {
			facts.Lotted = facts.Lotted || l.BatchID == b.ID
		}
		seen := map[string]bool{}
		for _, t := range s.ticketsWithBatch(htx) {
			if pk.members[htx][t.ID] != b.ID || seen[t.OrchardCode] {
				continue
			}
			seen[t.OrchardCode] = true
			o := s.orchards[htx][t.OrchardCode]
			lo := LotOrchard{Code: o.Code}
			for _, a := range s.areas[htx] {
				if a.ID == o.PUCID {
					area := a
					lo.PUC = &area
				}
			}
			facts.Orchards = append(facts.Orchards, lo)
		}
		for _, f := range s.facilities[htx] {
			if f.ID == b.FacilityID {
				facility := f
				facts.Facility = &facility
			}
		}
		return facts, b, true
	}
	return LotFacts{}, Batch{}, false
}

func (s *fakeStore) CreateLot(_ context.Context, htx string, lot ExportLot, gate func(LotFacts) error, record func(ExportLot) error) (ExportLot, error) {
	pk := s.packing()
	facts, b, found := s.lotFacts(htx, lot.BatchID)
	if !found {
		return ExportLot{}, errNotFound
	}
	if err := gate(facts); err != nil {
		return ExportLot{}, err
	}
	day := vietnamDay(lot.CreatedAt)
	key := htx + "/" + day.Format(dateLayout)
	pk.counters[key]++
	lot.LotCode, lot.Market = LotCode(htx, day, pk.counters[key]), b.Market
	lot.PUCCodes, lot.PHCCode = snapshotCodes(facts)
	lot.PackedOn, lot.KgOut, lot.BoxCount, lot.BoxSpec = b.PackedOn, b.KgOut, b.BoxCount, b.BoxSpec
	lot.ID = s.id()
	if err := record(lot); err != nil {
		pk.counters[key]-- // like the rolled-back transaction
		return ExportLot{}, err
	}
	pk.lots[htx] = append(pk.lots[htx], lot)
	return lot, nil
}

func (s *fakeStore) ListLots(_ context.Context, htx string, limit int) ([]ExportLot, error) {
	return append([]ExportLot(nil), s.packing().lots[htx]...), nil
}

func (s *fakeStore) GetLot(_ context.Context, htx, code string) (ExportLot, bool, error) {
	for _, l := range s.packing().lots[htx] {
		if l.LotCode == code {
			return l, true, nil
		}
	}
	return ExportLot{}, false, nil
}

func (s *fakeStore) GetLotByToken(_ context.Context, htx, token string) (ExportLot, bool, error) {
	for _, l := range s.packing().lots[htx] {
		if l.QRToken == token {
			return l, true, nil
		}
	}
	return ExportLot{}, false, nil
}

func (s *fakeStore) Trace(_ context.Context, htx string, lot ExportLot) (TraceData, error) {
	data := TraceData{Lot: lot}
	pk := s.packing()
	for _, t := range s.ticketsWithBatch(htx) {
		if pk.members[htx][t.ID] != lot.BatchID {
			continue
		}
		if data.HarvestFrom.IsZero() || t.HarvestedOn.Before(data.HarvestFrom) {
			data.HarvestFrom = t.HarvestedOn
		}
		if t.HarvestedOn.After(data.HarvestTo) {
			data.HarvestTo = t.HarvestedOn
		}
		data.Orchards++
		for _, f := range s.sprayFacts(htx, t.OrchardID, lot.Market, t.HarvestedOn) {
			data.Sprays = append(data.Sprays, TraceSpray{Pesticide: f.Pesticide, SprayedOn: f.PerformedOn, PHIDays: f.PHIDays})
		}
	}
	for _, code := range lot.PUCCodes {
		data.PUCs = append(data.PUCs, TraceCode{Code: code, HasCert: s.areas[htx][code].CertFileKey != ""})
	}
	data.Facility = TraceCode{Code: lot.PHCCode}
	return data, nil
}
