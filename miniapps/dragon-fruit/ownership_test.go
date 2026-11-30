// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"net/url"
	"testing"
)

// The review of #161: a farmer writes only for the orchards of their own household, and never replaces a line someone
// else wrote (a correction to WATER would otherwise lift the PHI wait of another household's spray).

func TestFarmerWritesOnlyForTheirOwnHousehold(t *testing.T) {
	server, store, _, p := intakeFixture(t)
	core := server.core.(*fakeCore)
	_ = store.SaveOrchard(bg, "BT", Orchard{Code: "Y", Name: "Vườn hộ Y", HouseholdID: "hh-other", PillarCount: 500, Variety: "red", PlantedYear: 2020})
	_ = store.SaveOrchard(bg, "BT", Orchard{Code: "Z", Name: "Vườn chưa gắn hộ", PillarCount: 500, Variety: "red", PlantedYear: 2020})
	mustStatus(t, do(server, "POST", "/field/logs", farmer, sprayForm("A", p.ID, "2026-11-28")), http.StatusSeeOther) // own orchard
	for _, orchard := range []string{"Y", "Z"} {
		mustStatus(t, do(server, "POST", "/field/logs", farmer, sprayForm(orchard, p.ID, "2026-11-28")), http.StatusForbidden)
	}
	mustStatus(t, do(server, "POST", "/field/logs", officer, sprayForm("Y", p.ID, "2026-11-28")), http.StatusSeeOther) // the office writes for every orchard
	if core.householdRole[len(core.householdRole)-1] != "farmer" {
		t.Errorf("Hasura was asked as %v, want the farmer role", core.householdRole)
	}
	core.householdErr = errNoCore
	rec := do(server, "POST", "/field/logs", farmer, sprayForm("A", p.ID, "2026-11-28"))
	mustStatus(t, rec, http.StatusBadGateway) // fail closed: the core cannot say whose orchard it is
	if n := len(store.intake().logs["BT"]); n != 2 {
		t.Errorf("logs = %d, want the farmer's and the officer's", n)
	}
}

func TestFarmerLightsOnlyTheirOwnOrchards(t *testing.T) {
	server, store, _, _ := intakeFixture(t)
	core := server.core.(*fakeCore)
	_ = store.SaveOrchard(bg, "BT", Orchard{Code: "Y", Name: "Vườn hộ Y", HouseholdID: "hh-other", PillarCount: 1200, Variety: "red", PlantedYear: 2020})
	for _, code := range []string{"A", "Y"} {
		mustStatus(t, do(server, "POST", "/manage/orchards/"+code+"/cycles", manager, cycleForm("D2", "LIGHTING")), http.StatusSeeOther)
	}
	mustStatus(t, do(server, "POST", "/field/orchards/Y/lighting", farmer, lightingForm("D2")), http.StatusForbidden)
	mustStatus(t, do(server, "POST", "/field/orchards/A/lighting", farmer, lightingForm("D2")), http.StatusSeeOther)
	core.householdErr = errNoCore
	mustStatus(t, do(server, "POST", "/field/orchards/A/lighting", farmer, lightingForm("D2")), http.StatusBadGateway)
	mustStatus(t, do(server, "POST", "/field/orchards/Y/lighting", officer, lightingForm("D2")), http.StatusSeeOther)
}

func TestFarmerCannotCorrectALineSomeoneElseWrote(t *testing.T) {
	server, store, _, p := intakeFixture(t)
	mustStatus(t, do(server, "POST", "/field/logs", officer, sprayForm("A", p.ID, "2026-11-28")), http.StatusSeeOther)
	officers := store.intake().logs["BT"][0]
	lift := url.Values{"corrects": {officers.ID}, "activity": {"WATER"}, "performed_on": {"2026-11-28"}}
	mustStatus(t, do(server, "POST", "/field/logs", farmer, lift), http.StatusForbidden)
	if len(store.intake().logs["BT"]) != 1 {
		t.Fatal("the farmer's correction of the officer's spray was saved")
	}
	// The PHI wait of the spray holds: VN still waits.
	mustStatus(t, do(server, "POST", "/intake/tickets", officer, ticketForm("VN")), http.StatusConflict)
	// The farmer corrects their own line, and the officer any line.
	mustStatus(t, do(server, "POST", "/field/logs", farmer, sprayForm("A", p.ID, "2026-11-27")), http.StatusSeeOther)
	own := store.intake().logs["BT"][1]
	mustStatus(t, do(server, "POST", "/field/logs", farmer, url.Values{"corrects": {own.ID}, "activity": {"WATER"}, "performed_on": {"2026-11-27"}}), http.StatusSeeOther)
	mustStatus(t, do(server, "POST", "/field/logs", officer, url.Values{"corrects": {officers.ID}, "activity": {"SPRAY"}, "pesticide_id": {p.ID},
		"performed_on": {"2026-11-26"}}), http.StatusSeeOther)
}
