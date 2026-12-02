// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"testing"
	"time"
)

func quarterFigures(server *Server, season, htx string) (int, map[string]any) {
	rec := relayRead(server, "/internal/reads/quarter-figures?season="+url.QueryEscape(season), htx)
	var body map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	return rec.Code, body
}

func TestQuarterFiguresSumsInternalPurchasesNetOfReversalsOnTheQuarterBoundaries(t *testing.T) {
	server, store, _ := ledgerFixture(t)
	ctx := context.Background()
	add := func(htx string, on, scope, kind string, vnd int64) {
		d, _ := time.Parse(dateLayout, on)
		if err := store.AddPosting(ctx, htx, Posting{PostedOn: d, Scope: scope, Kind: kind, HouseholdID: "hh1", HouseholdName: "Hộ", AmountVND: vnd, SourceApp: "manual", CreatedByName: "n"}); err != nil {
			t.Fatal(err)
		}
	}
	add("ST", "2026-09-30", "INTERNAL", "SALE", 1000) // the day before
	add("ST", "2026-10-01", "INTERNAL", "SALE", 100)  // the first day
	add("ST", "2026-11-15", "INTERNAL", "SALE", 50)
	add("ST", "2026-11-16", "INTERNAL", "SALE", -50)        // a reversal of it
	add("ST", "2026-12-31", "INTERNAL", "SALE", 20)         // the last day
	add("ST", "2027-01-01", "INTERNAL", "SALE", 1000)       // the next quarter
	add("ST", "2026-11-01", "EXTERNAL", "SALE", 5000)       // not a member
	add("ST", "2026-11-01", "INTERNAL", "SERVICE_FEE", 700) // not a purchase
	add("OTHER", "2026-11-01", "INTERNAL", "SALE", 9000)    // another cooperative
	code, body := quarterFigures(server, "2026-Q4", "ST")
	figures, _ := body["figures"].(map[string]any)
	if code != http.StatusOK || len(figures) != 1 || figures["member_purchases_vnd"] != 120.0 {
		t.Fatalf("%d %v", code, body)
	}
	code, body = quarterFigures(server, "2026-Q1", "ST")
	if figures, _ := body["figures"].(map[string]any); code != http.StatusOK || len(figures) != 1 || figures["member_purchases_vnd"] != nil {
		t.Errorf("no rows: %d %v", code, body)
	}
}

func TestQuarterFiguresRefusesBadSeasonsAndOtherTokens(t *testing.T) {
	server, _, _ := ledgerFixture(t)
	for _, season := range []string{"", "2026", "2026-Q5", "2026-Q0", "26-Q1", "2026-q1", "2026-Q1x"} {
		if code, _ := quarterFigures(server, season, "ST"); code != http.StatusBadRequest {
			t.Errorf("season %q: %d", season, code)
		}
	}
	path := "/internal/reads/quarter-figures?season=2026-Q4"
	mustStatus(t, do(server, "GET", path, accountantST, nil), 401) // a person may not use the read route, as on the other reads
	mustStatus(t, do(server, "GET", path, agentTokenFor("ST"), nil), 401)
	mustStatus(t, do(server, "GET", path, "", nil), 401)
}
