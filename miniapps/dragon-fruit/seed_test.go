// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
)

func TestSeedDemoMakesTheBTScene(t *testing.T) {
	_, store, core := seeded(t)
	if len(store.orchards["BT"]) != 4 || store.orchards["BT"]["A"].PillarCount != 1200 || store.orchards["BT"]["D"].Variety != "red" {
		t.Fatalf("orchards = %+v", store.orchards["BT"])
	}
	cycles, _ := store.ListCycles(bg, "BT", store.orchards["BT"]["A"].ID)
	open := 0
	for _, c := range cycles {
		if c.Status == "OPEN" {
			open++
		}
	}
	if open != 2 {
		t.Errorf("orchard A has %d open cycles, want the natural and the lighting one", open)
	}
	if lighting := store.lighting["BT"]; len(lighting) != 1 || !lighting[0].AdvancedByHTX {
		t.Errorf("lighting = %+v", lighting)
	}
	if core.registered[0] != "app:KL-01" {
		t.Errorf("registered = %v (app mode)", core.registered)
	}
	summary, err := seedDemo(bg, store, core, "BT", testNow)
	if err != nil || !strings.Contains(summary, "nothing added") || len(store.intake().logs["BT"]) != 2 {
		t.Errorf("second run: %q, %v, logs %d", summary, err, len(store.intake().logs["BT"]))
	}
	if _, err := seedDemo(bg, store, core, "bt", testNow); err == nil {
		t.Error("a lower-case cooperative was accepted")
	}
}

// The verification of spec section 5 on the seeded data, through the pages: VN takes orchard A's fruit, EU refuses it
// with 11 days left, and orchard C's fruit cannot ship to CN.
func TestSeededSceneMeetsSpecSection5(t *testing.T) {
	server, store, _ := seeded(t)
	ticket := func(orchard, market string) url.Values {
		return url.Values{"orchard_code": {orchard}, "market_code": {market}, "grade_code": {"G1"}, "harvested_on": {"2026-11-30"}, "weight_kg": {"250"}}
	}
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticket("A", "VN")), http.StatusSeeOther)
	mustContain(t, do(server, "POST", "/intake/tickets", officer, ticket("A", "EU")), "còn 11 ngày", "Anvil 5SC")
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticket("C", "CN")), http.StatusSeeOther) // C was never sprayed
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticket("B", "CN")), http.StatusSeeOther)
	ids := ticketIDs(store, "B/CN", "C/CN")
	form := url.Values{"market_code": {"CN"}, "facility_code": {demoFacility}, "packed_on": {"2026-11-30"}, "kg_out": {"480"}, "box_count": {"48"}, "ticket": ids}
	mustStatus(t, do(server, "POST", "/intake/batches", officer, form), http.StatusSeeOther)
	rec := do(server, "POST", "/intake/lots", manager, url.Values{"batch_id": {store.packing().batches["BT"][0].ID}, "cold_room_code": {demoColdRoom}})
	mustStatus(t, rec, http.StatusConflict)
	mustContain(t, rec, "vườn C", "BT-HTN-002 không có thị trường CN")
}
