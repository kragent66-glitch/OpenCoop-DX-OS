// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"net/http"
	"net/url"
	"testing"
)

func quarterFigures(server *Server, season, authorization string, extra ...string) (int, map[string]any) {
	rec := do(server, "GET", "/internal/reads/quarter-figures?season="+url.QueryEscape(season), authorization, nil, extra...)
	var body map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	return rec.Code, body
}

func TestQuarterFiguresSumsHarvestWeightsOnTheQuarterBoundaries(t *testing.T) {
	server, store, _ := newTestServer(t)
	add := func(htx, on string, kg int) {
		store.lots[htx] = append(store.lots[htx], HarvestLot{HarvestedOn: on, QuantityKg: kg})
	}
	add("LN", "2026-09-30", 1000) // the day before
	add("LN", "2026-10-01", 100)  // the first day
	add("LN", "2026-12-31", 20)   // the last day
	add("LN", "2027-01-01", 1000) // the next quarter
	add("ZZ", "2026-11-01", 7000) // another cooperative
	code, body := quarterFigures(server, "2026-Q4", actorToken, "X-Dxos-Htx", "LN")
	figures, _ := body["figures"].(map[string]any)
	if code != http.StatusOK || len(figures) != 1 || figures["harvest_kg"] != 120.0 {
		t.Fatalf("%d %v", code, body)
	}
	code, body = quarterFigures(server, "2026-Q1", actorToken, "X-Dxos-Htx", "LN")
	if figures, _ := body["figures"].(map[string]any); code != http.StatusOK || len(figures) != 1 || figures["harvest_kg"] != nil {
		t.Errorf("no rows: %d %v", code, body)
	}
}

func TestQuarterFiguresRefusesBadSeasonsAndOtherTokens(t *testing.T) {
	server, _, _ := newTestServer(t)
	for _, season := range []string{"", "2026", "2026-Q5", "2026-Q0", "26-Q1", "2026-q1", "2026-Q1x"} {
		if code, _ := quarterFigures(server, season, actorToken, "X-Dxos-Htx", "LN"); code != http.StatusBadRequest {
			t.Errorf("season %q: %d", season, code)
		}
	}
	for name, token := range map[string]string{"a manager": manager, "the agent": agentToken} {
		if code, _ := quarterFigures(server, "2026-Q4", token, "X-Dxos-Htx", "LN"); code != http.StatusForbidden {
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
