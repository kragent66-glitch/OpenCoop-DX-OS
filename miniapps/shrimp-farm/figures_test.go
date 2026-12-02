// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"net/http"
	"net/url"
	"testing"
	"time"
)

func quarterFigures(server *Server, season, authorization string, extra ...string) (int, map[string]any) {
	rec := do(server, "GET", "/internal/reads/quarter-figures?season="+url.QueryEscape(season), authorization, nil, extra...)
	var body map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	return rec.Code, body
}

func TestQuarterFiguresSumsHarvestWeightsOnTheQuarterBoundaries(t *testing.T) {
	server, store, _ := newTestServer(t)
	add := func(htx string, y int, m time.Month, d int, kg float64) {
		store.harvests[htx] = append(store.harvests[htx], Harvest{HarvestedOn: day(y, m, d), WeightKg: kg})
	}
	add("ST", 2026, time.September, 30, 1000) // the day before
	add("ST", 2026, time.October, 1, 100)     // the first day
	add("ST", 2026, time.December, 31, 20)    // the last day
	add("ST", 2027, time.January, 1, 1000)    // the next quarter
	add("TC", 2026, time.November, 1, 7000)   // another cooperative
	code, body := quarterFigures(server, "2026-Q4", actorToken, "X-Dxos-Htx", "ST")
	figures, _ := body["figures"].(map[string]any)
	if code != http.StatusOK || len(figures) != 1 || figures["harvest_kg"] != 120.0 {
		t.Fatalf("%d %v", code, body)
	}
	code, body = quarterFigures(server, "2026-Q1", actorToken, "X-Dxos-Htx", "ST")
	if figures, _ := body["figures"].(map[string]any); code != http.StatusOK || len(figures) != 1 || figures["harvest_kg"] != nil {
		t.Errorf("no rows: %d %v", code, body)
	}
}

func TestQuarterFiguresRefusesBadSeasonsAndOtherTokens(t *testing.T) {
	server, _, _ := newTestServer(t)
	for _, season := range []string{"", "2026", "2026-Q5", "2026-Q0", "26-Q1", "2026-q1", "2026-Q1x"} {
		if code, _ := quarterFigures(server, season, actorToken, "X-Dxos-Htx", "ST"); code != http.StatusBadRequest {
			t.Errorf("season %q: %d", season, code)
		}
	}
	for name, token := range map[string]string{"a manager": userToken("u1", "A", "ST", "manager"), "the agent": agentST} {
		if code, _ := quarterFigures(server, "2026-Q4", token, "X-Dxos-Htx", "ST"); code != http.StatusForbidden {
			t.Errorf("%s: %d", name, code)
		}
	}
	if code, _ := quarterFigures(server, "2026-Q4", actorToken); code != http.StatusUnauthorized {
		t.Errorf("no cooperative header: %d", code)
	}
	if code, _ := quarterFigures(server, "2026-Q4", ""); code != http.StatusUnauthorized {
		t.Errorf("no token: %d", code)
	}
}
