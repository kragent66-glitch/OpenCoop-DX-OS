// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"bytes"
	"context"
	"io"
	"log"
	"net/url"
	"strconv"
	"strings"
	"testing"
)

func captureLog(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	log.SetOutput(&buf)
	t.Cleanup(func() { log.SetOutput(io.Discard) })
	return &buf
}

func offsetReads(core *fakeCore, answer map[string]any) {
	core.reads = map[string]func(url.Values) (any, error){"coop-ledger/settlement-offset": func(q url.Values) (any, error) {
		out := map[string]any{"settlement_id": q.Get("settlement_id")}
		for k, v := range answer {
			out[k] = v
		}
		return out, nil
	}}
}

func settle(t *testing.T, server *Server, event int, id string) {
	t.Helper()
	body := eventBody(event, "ST", topicSettlementIssued, map[string]any{"settlement_id": id})
	mustStatus(t, relay(server, "POST", "/events/ledger-settlement", "ST", itoa(event), body), 200)
}

func itoa(n int) string { return strconv.Itoa(n) }

func TestAdvanceOffsetOfAHouseholdWithoutAContractIsWritten(t *testing.T) {
	server, store, core := newTestServer(t)
	store.advances["ST"] = []Advance{{LightingID: "L1", HouseholdID: "hh2", AmountVND: 400_000, AdvancedOn: day(2026, 3, 1)}}
	offsetReads(core, map[string]any{"household_id": "hh2", "season_code": "V1", "principal_vnd": 0, "interest_vnd": 0, "advances_vnd": 400_000, "issued_on": "2026-04-01"})
	settle(t, server, 21, "S1")
	if len(store.repayments["ST"]) != 1 {
		t.Fatalf("repayments = %+v", store.repayments["ST"])
	}
	r := store.repayments["ST"][0]
	if r.ContractID != "" || r.HouseholdID != "hh2" || r.AdvancesVND != 400_000 || r.Kind != kindOffset || r.AmountVND != 400_000 {
		t.Errorf("offset = %+v", r)
	}
	if bal, _ := store.AdvanceBalances(context.Background(), "ST"); bal["hh2"] != 0 {
		t.Errorf("the advance is still owed: %+v", bal)
	}
	if len(core.audits) != 1 || core.audits[0].subject != "household:hh2" {
		t.Errorf("audits = %+v", core.audits)
	}
}

func TestOffsetClampsAgainstRepaymentsDatedAfterTheAsOfDay(t *testing.T) {
	server, store, core, contractID := loanWorld(t)
	// 6 M of principal was repaid by hand on 1 May; the settlement was computed on 1 April and asks for all 10 M.
	store.repayments["ST"] = []Repayment{{ID: store.id(), ContractID: contractID, AmountVND: 6_000_000, PaidOn: day(2026, 5, 1)}}
	offsetReads(core, map[string]any{"household_id": "hh1", "season_code": "V1", "principal_vnd": 10_000_000, "interest_vnd": 295_890, "advances_vnd": 0, "issued_on": "2026-04-02", "as_of": "2026-04-01"})
	settle(t, server, 21, "S1")
	got := store.repayments["ST"][1]
	if got.PrincipalVND != 4_000_000 || got.InterestVND != 295_890 {
		t.Fatalf("offset = %+v, want principal 4 M (not 10 M) and the interest of 1 April", got)
	}
}

func TestShortfallIsAuditedAndShownToTheAccountantOnce(t *testing.T) {
	server, store, core, contractID := loanWorld(t)
	store.repayments["ST"] = []Repayment{{ID: store.id(), ContractID: contractID, AmountVND: 6_000_000, PaidOn: day(2026, 5, 1)}}
	offsetReads(core, map[string]any{"household_id": "hh1", "season_code": "V1", "principal_vnd": 10_000_000, "interest_vnd": 295_890, "advances_vnd": 0, "as_of": "2026-04-01", "issued_on": "2026-04-02"})
	settle(t, server, 21, "S1")
	if len(core.audits) != 1 || core.audits[0].details["asked_vnd"] != int64(10_295_890) || core.audits[0].details["applied_vnd"] != int64(4_295_890) || core.audits[0].details["shortfall_vnd"] != int64(6_000_000) {
		t.Fatalf("audit = %+v", core.audits)
	}
	if len(store.shortfalls["ST"]) != 1 || store.shortfalls["ST"][0].AskedVND != 10_295_890 || store.shortfalls["ST"][0].AppliedVND != 4_295_890 {
		t.Fatalf("shortfalls = %+v", store.shortfalls)
	}
	settle(t, server, 22, "S1") // the same settlement under a new event id: no second row, no second audit
	if len(store.shortfalls["ST"]) != 1 || len(core.audits) != 1 || len(store.repayments["ST"]) != 2 {
		t.Errorf("replay changed the book: %d shortfalls, %d audits, %d repayments", len(store.shortfalls["ST"]), len(core.audits), len(store.repayments["ST"]))
	}
	rec := do(server, "GET", "/contracts", accountantST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Bù trừ vượt dư nợ, cần hoàn cho thành viên", "6.000.000")
	mustStatus(t, do(server, "POST", "/shortfalls/"+store.shortfalls["ST"][0].ID+"/resolve", accountantST, url.Values{}), 303)
	lacks(t, do(server, "GET", "/contracts", accountantST, nil), "cần hoàn cho thành viên")
}

func TestReplayOfASmallOffsetUnderANewEventWritesNothing(t *testing.T) {
	server, store, core, _ := loanWorld(t)
	offsetReads(core, map[string]any{"household_id": "hh1", "season_code": "V1", "principal_vnd": 2_000_000, "interest_vnd": 0, "advances_vnd": 0, "as_of": "2026-04-01"})
	settle(t, server, 21, "S1")
	settle(t, server, 22, "S1")
	settle(t, server, 23, "S1")
	if len(store.repayments["ST"]) != 1 || store.repayments["ST"][0].PrincipalVND != 2_000_000 || len(store.shortfalls["ST"]) != 0 {
		t.Fatalf("repayments = %+v, shortfalls = %+v", store.repayments["ST"], store.shortfalls)
	}
}

func TestOffsetIsDatedAtTheLedgersAsOfAndFallsBackToIssuedOn(t *testing.T) {
	server, store, core, _ := loanWorld(t)
	offsetReads(core, map[string]any{"household_id": "hh1", "season_code": "V1", "principal_vnd": 1_000_000, "interest_vnd": 0, "advances_vnd": 0, "as_of": "2026-03-15", "issued_on": "2026-04-01"})
	settle(t, server, 21, "S1")
	offsetReads(core, map[string]any{"household_id": "hh1", "season_code": "V1", "principal_vnd": 1_000_000, "interest_vnd": 0, "advances_vnd": 0, "issued_on": "2026-04-01"})
	settle(t, server, 22, "S2")
	if got := store.repayments["ST"]; len(got) != 2 || !got[0].PaidOn.Equal(day(2026, 3, 15)) || !got[1].PaidOn.Equal(day(2026, 4, 1)) {
		t.Fatalf("repayments = %+v", got)
	}
}

func TestIgnoredEventsLogAWarningAndNegativePartsAreRefused(t *testing.T) {
	server, store, core := newTestServer(t)
	logs := captureLog(t)
	offsetReads(core, map[string]any{"household_id": "hh1", "season_code": "V1", "principal_vnd": -5, "interest_vnd": 0, "advances_vnd": 100, "issued_on": "2026-04-01"})
	settle(t, server, 21, "S1")
	if len(store.repayments["ST"]) != 0 || !store.received["ST"][21] {
		t.Errorf("negative part: repayments %+v", store.repayments)
	}
	if !strings.Contains(logs.String(), "event 21") || !strings.Contains(logs.String(), "negative") {
		t.Errorf("no warning with the event id and reason: %q", logs.String())
	}
	logs.Reset()
	core.reads = map[string]func(url.Values) (any, error){"dragon-fruit/lighting-cost": func(url.Values) (any, error) {
		return map[string]any{"household_id": "", "started_on": "2026-11-20", "cost_vnd": 450_000, "advanced_by_htx": true}, nil
	}}
	mustStatus(t, relay(server, "POST", "/events/dragon-fruit-lighting", "ST", "30", eventBody(30, "ST", topicLightingAdvanced, map[string]any{"lighting_id": "L1"})), 200)
	if !strings.Contains(logs.String(), "event 30") || !strings.Contains(logs.String(), "household") {
		t.Errorf("no warning for the lighting event: %q", logs.String())
	}
}

func TestSignalThreeDoesNotOverflowOnLargeDebt(t *testing.T) {
	big := int64(9_000_000_000_000_000) // 9 x 10^15: Outstanding x 500 x 80 would overflow int64
	if !overdueNearCap(Exposure{Outstanding: big, Overdue: big / 20}, 500) {
		t.Error("5 % overdue of a huge debt is at the cap")
	}
	if overdueNearCap(Exposure{Outstanding: big, Overdue: big / 100}, 500) {
		t.Error("1 % overdue is far from a 5 % cap")
	}
	if !overdueNearCap(Exposure{Outstanding: 100, Overdue: 4}, 500) || overdueNearCap(Exposure{Outstanding: 100, Overdue: 3}, 500) {
		t.Error("80 % of a 5 % cap is 4 of 100")
	}
}

func TestRemindAuditsEachSendAndResumesAfterATooManyRequests(t *testing.T) {
	server, _, core, contractID := loanWorld(t)
	body := `{"contract_id":"` + contractID + `"}`
	core.failNotify = func(n Notification) error {
		if len(n.Roles) > 0 {
			return &CoreError{Status: 429}
		}
		return nil
	}
	rec := act(server, "/agent/actions/loan-remind", body, "accountant")
	mustStatus(t, rec, 429)
	if len(core.notices) != 1 || len(core.audits) != 1 || core.audits[0].details["audience"] != "member" {
		t.Fatalf("the member send is not audited: %d notices, %+v", len(core.notices), core.audits)
	}
	if !strings.Contains(rec.Body.String(), "xã viên") {
		t.Errorf("the answer does not say who was told: %s", rec.Body.String())
	}
	core.failNotify = nil
	mustStatus(t, act(server, "/agent/actions/loan-remind", body, "manager"), 200)
	if len(core.notices) != 2 || core.notices[1].n.Roles[0] != "officer" || len(core.audits) != 2 || core.audits[1].details["audience"] != "officer" {
		t.Errorf("resume: %d notices, audits %+v", len(core.notices), core.audits)
	}
}

func TestAPureShortfallSettlementIsNeverAppliedLater(t *testing.T) {
	server, store, core := newTestServer(t)
	offsetReads(core, map[string]any{"household_id": "hh2", "season_code": "V1", "principal_vnd": 0, "interest_vnd": 0, "advances_vnd": 400_000, "as_of": "2026-04-01"})
	settle(t, server, 21, "S9") // hh2 owes nothing: a shortfall row only
	if len(store.repayments["ST"]) != 0 || len(store.shortfalls["ST"]) != 1 {
		t.Fatalf("repayments %+v, shortfalls %+v", store.repayments["ST"], store.shortfalls["ST"])
	}
	// A new advance arrives afterwards, then the same settlement is delivered again under a new event id.
	store.advances["ST"] = []Advance{{LightingID: "L2", HouseholdID: "hh2", AmountVND: 300_000, AdvancedOn: day(2026, 5, 1)}}
	settle(t, server, 22, "S9")
	if len(store.repayments["ST"]) != 0 || len(store.shortfalls["ST"]) != 1 {
		t.Errorf("the replay applied the settlement: repayments %+v", store.repayments["ST"])
	}
}
