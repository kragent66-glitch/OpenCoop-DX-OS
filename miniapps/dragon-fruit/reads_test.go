// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"net/http"
	"net/url"
	"testing"
)

// The internal reads other plugins call through the core (contract C5): the web's actor token, the HTX in X-Dxos-Htx.

func readJSON(t *testing.T, server *Server, path, authorization string, extra ...string) (int, map[string]any) {
	t.Helper()
	rec := do(server, "GET", path, authorization, nil, extra...)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func TestTicketAmountReturnsTheStoredPriceAndAmount(t *testing.T) {
	server, store, _, _ := intakeFixture(t)
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticketForm("VN")), http.StatusSeeOther)
	ticket := store.intake().tickets["BT"][0]
	// The price list moves after the weighing: the read still answers what was written on the ticket.
	_ = store.SavePrice(bg, "BT", Price{Date: day("2026-11-30"), Market: "VN", Grade: "G1", PriceVND: 99000})
	path := "/internal/reads/ticket-amount?ticket_id=" + ticket.ID
	code, body := readJSON(t, server, path, actorToken, "X-Dxos-Htx", "BT")
	if code != http.StatusOK || body["ticket_id"] != ticket.ID || body["household_id"] != "hh-f1" || body["status"] != "CONFIRMED" ||
		body["unit_price_vnd"] != 25000.0 || body["amount_vnd"] != 12500000.0 || body["weight_kg"] != 500.0 ||
		body["market_code"] != "VN" || body["grade_code"] != "G1" || body["harvested_on"] == nil {
		t.Fatalf("%d %v", code, body)
	}
	mustStatus(t, do(server, "POST", "/intake/tickets/"+ticket.ID+"/void", officer, url.Values{"reason": {"Cân nhầm"}}), http.StatusSeeOther)
	if _, body := readJSON(t, server, path, actorToken, "X-Dxos-Htx", "BT"); body["status"] != "VOID" || body["amount_vnd"] != 12500000.0 {
		t.Errorf("voided: %v", body)
	}
	// Another cooperative never sees it; a made-up or malformed id is just as absent.
	if code, _ := readJSON(t, server, path, actorToken, "X-Dxos-Htx", "OT"); code != http.StatusNotFound {
		t.Errorf("another HTX: %d", code)
	}
	if code, _ := readJSON(t, server, "/internal/reads/ticket-amount?ticket_id=00000000-0000-0000-0000-000000000000", actorToken, "X-Dxos-Htx", "BT"); code != http.StatusNotFound {
		t.Errorf("unknown id: %d", code)
	}
	if code, _ := readJSON(t, server, "/internal/reads/ticket-amount?ticket_id=nope", actorToken, "X-Dxos-Htx", "BT"); code != http.StatusBadRequest {
		t.Errorf("bad id: %d", code)
	}
}

func TestLightingCostTakesTheHouseholdFromTheOrchard(t *testing.T) {
	server, store, _ := newTestServer(t)
	newOrchard(t, store, "A", 1200)
	mustStatus(t, do(server, "POST", "/manage/orchards/A/cycles", manager, cycleForm("D2", "LIGHTING")), http.StatusSeeOther)
	mustStatus(t, do(server, "POST", "/field/orchards/A/lighting", officer, lightingForm("D2")), http.StatusSeeOther)
	id := store.lighting["BT"][0].ID
	path := "/internal/reads/lighting-cost?lighting_id=" + id
	code, body := readJSON(t, server, path, actorToken, "X-Dxos-Htx", "BT")
	if code != http.StatusOK || body["lighting_id"] != id || body["household_id"] != "hh-f1" || body["kwh_consumed"] != 120.0 ||
		body["cost_vnd"] != 360000.0 || body["advanced_by_htx"] != true || body["started_on"] != "2026-11-25" {
		t.Fatalf("%d %v", code, body)
	}
	if code, _ := readJSON(t, server, path, actorToken, "X-Dxos-Htx", "OT"); code != http.StatusNotFound {
		t.Errorf("another HTX: %d", code)
	}
}

func TestReadsAcceptOnlyTheActorTokenWithAnHTX(t *testing.T) {
	server, store, _, _ := intakeFixture(t)
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticketForm("VN")), http.StatusSeeOther)
	path := "/internal/reads/ticket-amount?ticket_id=" + store.intake().tickets["BT"][0].ID
	for name, c := range map[string]struct {
		auth  string
		extra []string
		want  int
	}{
		"officer token":      {officer, []string{"X-Dxos-Htx", "BT"}, http.StatusForbidden},
		"agent token":        {agentToken, []string{"X-Dxos-Htx", "BT"}, http.StatusForbidden},
		"no token":           {"", []string{"X-Dxos-Htx", "BT"}, http.StatusUnauthorized},
		"actor without HTX":  {actorToken, nil, http.StatusUnauthorized},
		"actor with bad HTX": {actorToken, []string{"X-Dxos-Htx", "bt;x"}, http.StatusUnauthorized},
		"no gateway secret":  {actorToken, []string{"X-Dxos-App-Gateway", "", "X-Dxos-Htx", "BT"}, http.StatusForbidden},
	} {
		if rec := do(server, "GET", path, c.auth, nil, c.extra...); rec.Code != c.want {
			t.Errorf("%s: %d, want %d", name, rec.Code, c.want)
		}
	}
	// A person's token with the header does not become the actor, and the actor token does not open the pages.
	if rec := do(server, "GET", "/intake/tickets", actorToken, nil, "X-Dxos-Htx", "BT"); rec.Code == http.StatusOK {
		t.Error("the actor token read a page")
	}
}
