// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/url"
	"strings"
	"testing"
)

func plotForm(code string, extra url.Values) url.Values {
	form := url.Values{"code": {code}, "name": {"Ruộng " + code}, "area_m2": {"3600"}, "rotation": {"RICE_ONLY"}}
	for k, v := range extra {
		form[k] = v
	}
	return form
}

func TestSavePlotCopiesTheAccountWheneverTheCoreAnswers(t *testing.T) {
	server, store, core := seeded(t)
	ctx := context.Background()
	// The account of hh1 changed in the core since the plot was saved: saving again with the same household takes the new one.
	core.households = []Household{{ID: "hh1", Name: "Hộ Một", KeycloakUserID: "farmer-1b"}, {ID: "hh2", Name: "Hộ Hai", KeycloakUserID: "farmer-2"}}
	mustStatus(t, do(server, "POST", "/plots", officer, plotForm("R1", url.Values{"household_id": {"hh1"}, "awd_enrolled": {"on"}})), 303)
	if p, _, _ := store.Plot(ctx, "MX", "R1"); p.HouseholdUserID != "farmer-1b" || p.HouseholdID != "hh1" || !p.AWDEnrolled {
		t.Errorf("plot after the save = %+v", p)
	}
	if len(core.audits) != 0 {
		t.Errorf("the household did not change, yet audits = %v", core.ops())
	}
	// The core does not answer: the same household keeps the account copied before; another household is refused.
	core.failHouseholds = errNoCore
	mustStatus(t, do(server, "POST", "/plots", officer, plotForm("R1", url.Values{"household_id": {"hh1"}})), 303)
	if p, _, _ := store.Plot(ctx, "MX", "R1"); p.HouseholdUserID != "farmer-1b" {
		t.Errorf("the account was lost while the core was down: %+v", p)
	}
	rec := do(server, "POST", "/plots", officer, plotForm("R1", url.Values{"household_id": {"hh2"}}))
	mustStatus(t, rec, 502)
	if p, _, _ := store.Plot(ctx, "MX", "R1"); p.HouseholdID != "hh1" {
		t.Errorf("the household changed while the core was down: %+v", p)
	}
	// A form that leaves the household out keeps it.
	mustStatus(t, do(server, "POST", "/plots", officer, plotForm("R1", nil)), 303)
	if p, _, _ := store.Plot(ctx, "MX", "R1"); p.HouseholdID != "hh1" || p.HouseholdUserID != "farmer-1b" {
		t.Errorf("the household was dropped: %+v", p)
	}
	// A household that is not in the cooperative's list is refused.
	core.failHouseholds = nil
	mustStatus(t, do(server, "POST", "/plots", officer, plotForm("R1", url.Values{"household_id": {"hh-unknown"}})), 422)
}

func TestAChangeOfHouseholdIsAudited(t *testing.T) {
	server, store, core := seeded(t)
	mustStatus(t, do(server, "POST", "/plots", officer, plotForm("R1", url.Values{"household_id": {"hh2"}, "awd_enrolled": {"on"}})), 303)
	if len(core.audits) != 1 || core.audits[0].Op != "PLOT_HOUSEHOLD_CHANGED" || core.audits[0].Subject != "plot:R1" ||
		core.audits[0].Details["from_household_id"] != "hh1" || core.audits[0].Details["to_household_id"] != "hh2" {
		t.Fatalf("audits = %+v", core.audits)
	}
	if p, _, _ := store.Plot(context.Background(), "MX", "R1"); p.HouseholdID != "hh2" || p.HouseholdUserID != "farmer-2" {
		t.Errorf("plot = %+v", p)
	}
	// The core refuses the audit entry: nothing changes.
	core.failAudit = errNoCore
	mustStatus(t, do(server, "POST", "/plots", officer, plotForm("R1", url.Values{"household_id": {"hh1"}})), 502)
	if p, _, _ := store.Plot(context.Background(), "MX", "R1"); p.HouseholdID != "hh2" {
		t.Errorf("the household changed although the core did not take the audit: %+v", p)
	}
}

func TestPlotFormsAndRotationLink(t *testing.T) {
	server, store, _ := seeded(t)
	ctx := context.Background()
	// RICE_ONLY with a pond, and a bad code, are refused with a message.
	mustStatus(t, do(server, "POST", "/plots", officer, plotForm("R9", url.Values{"shrimp_pond_code": {"A1"}})), 400)
	mustStatus(t, do(server, "POST", "/plots", officer, plotForm("-bad", nil)), 400)
	mustStatus(t, do(server, "POST", "/plots", officer, plotForm("R9", url.Values{"area_m2": {"many"}})), 400)
	if _, found, _ := store.Plot(ctx, "MX", "R9"); found {
		t.Error("a refused plot was saved")
	}
	mustStatus(t, do(server, "POST", "/plots", officer, plotForm("R4", url.Values{"rotation": {"RICE_SHRIMP"}, "shrimp_pond_code": {"A2"}})), 303)
	rec := do(server, "GET", "/plots", officer, nil)
	// a rotation plot links to the shrimp pond page of the other plugin; the plugin reads no shrimp table
	contains(t, rec, "Luân canh với ao A1", `href="/apps/shrimp-farm/ponds/A1"`, "Luân canh với ao A2", "Hộ Một")
	// stop a plot
	mustStatus(t, do(server, "POST", "/plots/R2/deactivate", officer, url.Values{}), 303)
	if p, _, _ := store.Plot(ctx, "MX", "R2"); p.Active {
		t.Error("the plot is still active")
	}
	contains(t, do(server, "GET", "/plots", officer, nil), "đã ngừng")
	mustStatus(t, do(server, "POST", "/plots/NOPE/deactivate", officer, url.Values{}), 404)
	mustStatus(t, do(server, "POST", "/plots/bad%20code/deactivate", officer, url.Values{}), 404)
	// a farmer sees the list but no form
	if strings.Contains(do(server, "GET", "/plots", farmer1, nil).Body.String(), "<form") {
		t.Error("a farmer is offered the plot form")
	}
}
