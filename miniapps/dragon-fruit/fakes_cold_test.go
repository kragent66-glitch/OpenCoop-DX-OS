// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"sort"
	"time"
)

// The in-memory ColdStore of the tests, and the cold room part of the fake core.

type fakeCold struct {
	rooms  map[string]map[string]ColdRoom
	alerts map[string]bool // "<htx>/<key>/<day>"
}

func (s *fakeStore) cold() *fakeCold {
	if s.cd == nil {
		s.cd = &fakeCold{rooms: map[string]map[string]ColdRoom{}, alerts: map[string]bool{}}
	}
	return s.cd
}

func (s *fakeStore) ListColdRooms(_ context.Context, htx string) ([]ColdRoom, error) {
	return sortedValues(s.cold().rooms[htx]), nil
}

func (s *fakeStore) GetColdRoom(_ context.Context, htx, code string) (ColdRoom, bool, error) {
	room, ok := s.cold().rooms[htx][code]
	return room, ok, nil
}

func (s *fakeStore) SaveColdRoom(_ context.Context, htx string, room ColdRoom) error {
	if s.cold().rooms[htx] == nil {
		s.cold().rooms[htx] = map[string]ColdRoom{}
	}
	room.Active = true
	s.cold().rooms[htx][room.Code] = room
	return nil
}

func (s *fakeStore) DeactivateColdRoom(_ context.Context, htx, code string) error {
	if room, ok := s.cold().rooms[htx][code]; ok {
		room.Active = false
		s.cold().rooms[htx][code] = room
	}
	return nil
}

func (s *fakeStore) ClaimAlert(_ context.Context, htx, key string, day time.Time) (bool, error) {
	k := htx + "/" + key + "/" + day.Format(dateLayout)
	if s.cold().alerts[k] {
		return false, nil
	}
	s.cold().alerts[k] = true
	return true, nil
}

func (s *fakeStore) HarvestSoon(_ context.Context, htx string, from, to time.Time) ([]HarvestSoon, error) {
	var out []HarvestSoon
	for _, o := range s.orchards[htx] {
		for _, c := range s.cycles[htx] {
			if c.OrchardID == o.ID && o.Active && c.Status != "CLOSED" && !c.ExpectedHarvestOn.Before(from) && !c.ExpectedHarvestOn.After(to) {
				out = append(out, HarvestSoon{OrchardID: o.ID, OrchardCode: o.Code, CycleCode: c.CycleCode, ExpectedHarvestOn: c.ExpectedHarvestOn})
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].OrchardCode < out[j].OrchardCode })
	return out, nil
}

func (s *fakeStore) SprayFacts(_ context.Context, htx, orchardID, market string, harvestOn time.Time) ([]SprayFact, error) {
	return s.sprayFacts(htx, orchardID, market, harvestOn), nil
}

func (s *fakeStore) ExpiringCodes(_ context.Context, htx string, from, to time.Time) ([]ExpiringCode, error) {
	var out []ExpiringCode
	for _, a := range sortedValues(s.areas[htx]) {
		if !a.ValidTo.Before(from) && !a.ValidTo.After(to) {
			out = append(out, ExpiringCode{Kind: "puc", Code: a.Code, ValidTo: a.ValidTo})
		}
	}
	for _, f := range sortedValues(s.facilities[htx]) {
		if !f.ValidTo.Before(from) && !f.ValidTo.After(to) {
			out = append(out, ExpiringCode{Kind: "phc", Code: f.Code, ValidTo: f.ValidTo})
		}
	}
	return out, nil
}

func (s *fakeStore) HasData(_ context.Context, htx string) (bool, error) {
	return len(s.orchards[htx])+len(s.markets[htx]) > 0, nil
}

func (c *fakeCore) RegisterColdRoom(_ context.Context, who Caller, code, name string) error {
	c.registered = append(c.registered, modeOf(who)+":"+code)
	return c.failRegister
}

func (c *fakeCore) RetireColdRoom(_ context.Context, who Caller, code string) error {
	c.retired = append(c.retired, modeOf(who)+":"+code)
	return nil
}

func (c *fakeCore) LatestColdRooms(_ context.Context, who Caller) (map[string]ColdLatest, error) {
	c.latestCalls = append(c.latestCalls, who)
	return c.coldLatest, c.failLatest
}

func (c *fakeCore) ColdRoomReadings(_ context.Context, who Caller, code, sensor string, since time.Time, limit int) ([]Reading, error) {
	c.readingCalls = append(c.readingCalls, who)
	return c.coldReadings[code+"/"+sensor], c.failReadings
}

func modeOf(who Caller) string {
	if who.Authorization != "" {
		return "user"
	}
	return "app"
}
