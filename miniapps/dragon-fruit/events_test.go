// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"net/http"
	"net/url"
	"testing"
)

// Part 5: the plugin tells the core's event box about the fruit it bought and the electricity it advanced.

func TestTicketAndVoidAreAnnouncedOnce(t *testing.T) {
	server, store, _, _ := intakeFixture(t)
	core := server.core.(*fakeCore)
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticketForm("VN")), http.StatusSeeOther)
	ticket := store.intake().tickets["BT"][0]
	if len(core.emitted) != 1 || core.emitted[0].topic != topicIntakeConfirmed || core.emitted[0].subject != "ticket:"+ticket.ID+":confirmed" ||
		core.emitted[0].who.Htx != "BT" || core.emitted[0].who.Authorization != "" {
		t.Fatalf("emitted = %+v (one event, in app mode)", core.emitted)
	}
	p := core.emitted[0].payload
	if p["ticket_id"] != ticket.ID || p["household_id"] != "hh-f1" || p["market_code"] != "VN" || p["weight_kg"] != 500.0 {
		t.Errorf("payload = %v", p)
	}
	for key := range p {
		if key == "amount_vnd" || key == "unit_price_vnd" {
			t.Errorf("the event carries money (%s): every receiver of the topic sees it", key)
		}
	}
	mustStatus(t, do(server, "POST", "/intake/tickets/"+ticket.ID+"/void", officer, url.Values{"reason": {"Cân nhầm"}}), http.StatusSeeOther)
	if len(core.emitted) != 2 || core.emitted[1].topic != topicIntakeVoided || core.emitted[1].subject != "ticket:"+ticket.ID+":voided" {
		t.Errorf("emitted = %+v", core.emitted)
	}
	// A refused ticket (PHI gate, no price) announces nothing.
	form := ticketForm("EU")
	form.Set("grade_code", "G2")
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, form), http.StatusConflict)
	if len(core.emitted) != 2 {
		t.Errorf("a refused ticket was announced: %+v", core.emitted)
	}
}

func TestOnlyAnAdvanceOfTheCooperativeIsAnnounced(t *testing.T) {
	server, store, _ := newTestServer(t)
	core := server.core.(*fakeCore)
	newOrchard(t, store, "A", 1200)
	mustStatus(t, do(server, "POST", "/manage/orchards/A/cycles", manager, cycleForm("D2", "LIGHTING")), http.StatusSeeOther)
	mustStatus(t, do(server, "POST", "/field/orchards/A/lighting", farmer, lightingForm("D2")), http.StatusSeeOther) // not advanced
	if len(core.emitted) != 0 {
		t.Fatalf("a lighting the farmer paid was announced: %+v", core.emitted)
	}
	mustStatus(t, do(server, "POST", "/field/orchards/A/lighting", officer, lightingForm("D2")), http.StatusSeeOther)
	if len(core.emitted) != 1 || core.emitted[0].topic != topicLightingAdvanced || core.emitted[0].subject != "lighting:"+store.lighting["BT"][1].ID+":advanced" {
		t.Fatalf("emitted = %+v", core.emitted)
	}
	p := core.emitted[0].payload
	if p["household_id"] != "hh-f1" || p["nights"] != 1 || p["kwh_consumed"] != 120.0 || p["electricity_cost_vnd"] != nil {
		t.Errorf("payload = %v", p)
	}
}

func TestEventsTheCoreDidNotTakeAreSentByTheWorkerInOrder(t *testing.T) {
	server, store, _, _ := intakeFixture(t)
	core := server.core.(*fakeCore)
	core.failEmit = func(string) error { return errNoCore }
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticketForm("VN")), http.StatusSeeOther) // saved all the same
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticketForm("VN")), http.StatusSeeOther)
	if len(store.intake().tickets["BT"]) != 2 || len(core.emitted) != 0 {
		t.Fatalf("tickets %d, emitted %d", len(store.intake().tickets["BT"]), len(core.emitted))
	}
	core.failEmit = nil
	mustStatus(t, do(server, "GET", "/agent/orchard-and-cold-watch", agentToken, nil), http.StatusOK)
	if len(core.emitted) != 2 || core.emitted[0].subject != "ticket:"+store.intake().tickets["BT"][0].ID+":confirmed" {
		t.Fatalf("the worker sent %+v, want both, oldest first", core.emitted)
	}
	// Sent events are not sent again.
	mustStatus(t, do(server, "GET", "/agent/orchard-and-cold-watch", agentToken, nil), http.StatusOK)
	if len(core.emitted) != 2 {
		t.Errorf("sent again: %d", len(core.emitted))
	}
}

func TestRateLimitStopsTheFlushAndARefusedEventDoesNotBlockTheRest(t *testing.T) {
	server, store, _, _ := intakeFixture(t)
	core := server.core.(*fakeCore)
	core.failEmit = func(string) error { return &CoreError{Status: http.StatusTooManyRequests, Code: "RATE_LIMITED"} }
	for i := 0; i < 3; i++ {
		mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticketForm("VN")), http.StatusSeeOther)
	}
	tickets := store.intake().tickets["BT"]
	// Each page tried once and stopped at the first 429, so only the oldest event was tried, three times: order is kept.
	if store.events[0].Attempts != 3 || store.events[1].Attempts != 0 || store.events[2].Attempts != 0 {
		t.Errorf("attempts = %d, %d, %d", store.events[0].Attempts, store.events[1].Attempts, store.events[2].Attempts)
	}
	bad := "ticket:" + tickets[0].ID + ":confirmed"
	core.failEmit = func(subject string) error {
		if subject == bad {
			return &CoreError{Status: http.StatusBadRequest, Code: "VALIDATION_ERROR"}
		}
		return nil
	}
	if _, err := server.flushEvents(bg, "BT"); err != nil {
		t.Fatal(err)
	}
	if len(core.emitted) != 2 || store.events[0].sent || store.events[0].lastErr != "400 VALIDATION_ERROR" {
		t.Errorf("emitted %+v, first %+v", core.emitted, store.events[0])
	}
}

func TestAnEventThatKeepsFailingShowsOnTheOverview(t *testing.T) {
	server, store, _, _ := intakeFixture(t)
	core := server.core.(*fakeCore)
	core.failEmit = func(string) error { return &CoreError{Status: http.StatusBadRequest} }
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticketForm("VN")), http.StatusSeeOther)
	for i := 0; i < maxEventAttempts; i++ {
		_, _ = server.flushEvents(bg, "BT")
	}
	if store.events[0].Attempts != maxEventAttempts {
		t.Fatalf("attempts = %d", store.events[0].Attempts)
	}
	_, _ = server.flushEvents(bg, "BT") // no more tries
	if store.events[0].Attempts != maxEventAttempts {
		t.Errorf("tried past the limit: %d", store.events[0].Attempts)
	}
	var answer struct {
		Cards []card `json:"cards"`
	}
	_ = json.Unmarshal(do(server, "GET", "/dashboards/overview", manager, nil).Body.Bytes(), &answer)
	found := false
	for _, c := range answer.Cards {
		found = found || (c.Label == "Sự kiện lõi chưa nhận" && c.Value == 1.0 && c.Status == "warn")
	}
	if !found {
		t.Errorf("cards = %+v", answer.Cards)
	}
}
