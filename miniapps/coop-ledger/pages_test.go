// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/url"
	"strings"
	"testing"
	"time"
)

func ledgerFixture(t *testing.T) (*Server, *fakeStore, *fakeCore) {
	t.Helper()
	server, store, core := newTestServer(t)
	core.households = []Household{{ID: "hh1", Name: "Hộ Ba", KeycloakUserID: "u3"}, {ID: "hh2", Name: "Hộ Năm", KeycloakUserID: "u6"},
		{ID: "hh5", Name: "Hộ Kiểm Soát", KeycloakUserID: "u5"}}
	return server, store, core
}

func posting(scope, kind, household, amount, usage, ref string) url.Values {
	return url.Values{"posted_on": {"2026-06-15"}, "scope": {scope}, "kind": {kind}, "household_id": {household}, "amount_vnd": {amount},
		"service_usage_vnd": {usage}, "source_ref": {ref}}
}

func TestPostingsSplitInternalAndExternalAndAreIdempotent(t *testing.T) {
	server, store, _ := ledgerFixture(t)
	mustStatus(t, do(server, "POST", "/postings", accountantST, posting("INTERNAL", "SERVICE_FEE", "hh1", "30.000.000", "300.000.000", "PT-001")), 303)
	mustStatus(t, do(server, "POST", "/postings", accountantST, posting("INTERNAL", "SERVICE_FEE", "hh2", "10.000.000", "100.000.000", "PT-002")), 303)
	mustStatus(t, do(server, "POST", "/postings", accountantST, posting("EXTERNAL", "SALE", "", "50.000.000", "0", "HD-77")), 303)
	mustStatus(t, do(server, "POST", "/postings", accountantST, posting("EXTERNAL", "OTHER_COST", "", "5.000.000", "0", "")), 303)
	mustStatus(t, do(server, "POST", "/postings", accountantST, posting("INTERNAL", "SERVICE_FEE", "hh1", "1", "0", "PT-001")), 409) // same voucher
	if p := store.postings["ST"][3]; p.AmountVND != -5_000_000 {
		t.Errorf("a cost is stored negative: %+v", p)
	}
	rec := do(server, "GET", "/postings?year=2026", accountantST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "40.000.000 đ", "45.000.000 đ") // internal, external
	for i, bad := range []url.Values{
		posting("INTERNAL", "SALE", "", "1000", "0", ""),         // internal without a member
		posting("EXTERNAL", "SALE", "hh1", "1000", "5", ""),      // usage on an external posting
		posting("INTERNAL", "SALE", "hh-other", "1000", "0", ""), // not a household of the cooperative
		posting("INTERNAL", "GIFT", "hh1", "1000", "0", ""),      // no such kind
		posting("INTERNAL", "SALE", "hh1", "0", "0", ""),         // zero
	} {
		if rec := do(server, "POST", "/postings", accountantST, bad); rec.Code != 422 {
			t.Errorf("case %d: %d", i, rec.Code)
		}
	}
	mustStatus(t, do(server, "POST", "/postings", officerST, posting("EXTERNAL", "SALE", "", "1", "0", "")), 403)
	mustStatus(t, do(server, "GET", "/postings", farmerST, nil), 403)
}

func TestSettlementFromDraftToPaid(t *testing.T) {
	server, store, core := ledgerFixture(t)
	form := url.Values{"household_id": {"hh1"}, "season_code": {"2027-V1"}, "sales_vnd": {"75.993.375"}, "principal_vnd": {"30.000.000"},
		"interest_vnd": {"900.000"}, "service_fee_vnd": {"1.500.000"}}
	mustStatus(t, do(server, "POST", "/settlements", accountantST, form), 303)
	st := store.settlements["ST"][0]
	if st.NetVND != 43_593_375 || st.HouseholdName != "Hộ Ba" {
		t.Fatalf("settlement = %+v", st)
	}
	mustStatus(t, do(server, "POST", "/settlements", accountantST, form), 409) // one per household and season
	mustStatus(t, do(server, "POST", "/settlements/"+st.ID+"/pay", accountantST, url.Values{}), 409)
	mustStatus(t, do(server, "POST", "/settlements/"+st.ID+"/issue", accountantST, url.Values{}), 303)
	st = store.settlements["ST"][0]
	if st.DueOn == nil || !st.DueOn.Equal(day(2026, 12, 7)) || len(core.audits) != 1 {
		t.Fatalf("issued = %+v, audits = %d", st, len(core.audits))
	}
	mustStatus(t, do(server, "POST", "/settlements/"+st.ID+"/void", accountantST, url.Values{}), 409) // issued cannot be voided
	mustStatus(t, do(server, "POST", "/settlements/"+st.ID+"/pay", accountantST, url.Values{}), 303)
	// The member sees it, without the draft of another season.
	mustStatus(t, do(server, "POST", "/settlements", accountantST, url.Values{"household_id": {"hh1"}, "season_code": {"2027-V2"}, "sales_vnd": {"1000"}}), 303)
	core.households = []Household{{ID: "hh1", Name: "Hộ Ba", KeycloakUserID: "u3"}}
	page := do(server, "GET", "/mine", farmerST, nil)
	contains(t, page, "43.593.375 đ", "Đã trả")
	lacks(t, page, "2027-V2")
}

func TestALostSeasonStaysOwed(t *testing.T) {
	server, store, _ := ledgerFixture(t)
	mustStatus(t, do(server, "POST", "/settlements", managerST, url.Values{"household_id": {"hh2"}, "season_code": {"V1"}, "sales_vnd": {"10.000.000"}, "principal_vnd": {"40.000.000"}}), 303)
	if st := store.settlements["ST"][0]; st.NetVND != -30_000_000 {
		t.Errorf("net = %d", st.NetVND)
	}
	contains(t, do(server, "GET", "/settlements", managerST, nil), "-30.000.000 đ", "thành viên còn nợ")
	id := store.settlements["ST"][0].ID
	mustStatus(t, do(server, "POST", "/settlements/"+id+"/issue", accountantST, url.Values{}), 303)
	lacks(t, do(server, "GET", "/settlements", managerST, nil), ">Đã trả</button>") // no button for a debt
	mustStatus(t, do(server, "POST", "/settlements/"+id+"/pay", accountantST, url.Values{}), 409)
	if st := store.settlements["ST"][0]; st.Status != "ISSUED" || st.PaidOn != nil {
		t.Errorf("a debt was marked paid: %+v", st)
	}
}

// distributionYear posts a year: internal 100 M (hh1 used 300 M of services, hh2 100 M), external 50 M.
func distributionYear(t *testing.T, server *Server) {
	t.Helper()
	mustStatus(t, do(server, "POST", "/postings", accountantST, posting("INTERNAL", "SERVICE_FEE", "hh1", "75.000.000", "300.000.000", "")), 303)
	mustStatus(t, do(server, "POST", "/postings", accountantST, posting("INTERNAL", "SERVICE_FEE", "hh2", "25.000.000", "100.000.000", "")), 303)
	mustStatus(t, do(server, "POST", "/postings", accountantST, posting("EXTERNAL", "SALE", "", "50.000.000", "0", "")), 303)
}

func TestDistributionPreparedCheckedByTheBoardApprovedByTheAssembly(t *testing.T) {
	server, store, core := ledgerFixture(t)
	distributionYear(t, server)
	mustStatus(t, do(server, "POST", "/supervisors", managerST, url.Values{"household_id": {"hh5"}}), 303)
	mustStatus(t, do(server, "POST", "/supervisors", managerST, url.Values{"household_id": {"hh-none"}}), 422)
	mustStatus(t, do(server, "POST", "/distributions", accountantST, url.Values{"fiscal_year": {"2026"}, "fund_pct": {"20"}}), 303)
	d := store.distributions["ST"][0]
	if d.InternalResultVND != 100_000_000 || d.ExternalResultVND != 50_000_000 || d.DistributableVND != 80_000_000 || d.TotalUsageVND != 400_000_000 {
		t.Fatalf("distribution = %+v", d)
	}
	lines := store.lines["ST"]
	if len(lines) != 2 || lines[0].AmountVND != 60_000_000 || lines[1].AmountVND != 20_000_000 {
		t.Fatalf("lines = %+v", lines)
	}
	mustStatus(t, do(server, "POST", "/distributions", accountantST, url.Values{"fiscal_year": {"2026"}, "fund_pct": {"10"}}), 409) // one per year
	// The manager cannot approve before the board checked, and cannot check.
	approve := url.Values{"assembly_ref": {"BB-01/2027"}, "approved_on": {"2026-11-30"}}
	mustStatus(t, do(server, "POST", "/distributions/"+d.ID+"/approve", managerST, approve), 409)
	mustStatus(t, do(server, "POST", "/distributions/"+d.ID+"/check", managerST, url.Values{}), 403)
	mustStatus(t, do(server, "POST", "/distributions/"+d.ID+"/check", farmerST, url.Values{}), 403) // not on the board
	mustStatus(t, do(server, "GET", "/distributions/"+d.ID, farmerST, nil), 403)
	board := do(server, "GET", "/distributions/"+d.ID, boardST, nil)
	mustStatus(t, board, 200)
	contains(t, board, "60.000.000 đ", "Tôi đã kiểm tra số liệu")
	mustStatus(t, do(server, "POST", "/distributions/"+d.ID+"/check", boardST, url.Values{}), 303)
	mustStatus(t, do(server, "POST", "/distributions/"+d.ID+"/discard", accountantST, url.Values{}), 409) // checked, not a draft
	mustStatus(t, do(server, "POST", "/distributions/"+d.ID+"/approve", accountantST, approve), 403)
	core.failAudit = errNoCore // the approval waits for its audit event
	mustStatus(t, do(server, "POST", "/distributions/"+d.ID+"/approve", managerST, approve), 502)
	if d := store.distributions["ST"][0]; d.Status != "CHECKED" || d.AssemblyRef != "" {
		t.Fatalf("approved without its audit event: %+v", d)
	}
	core.failAudit = nil
	mustStatus(t, do(server, "POST", "/distributions/"+d.ID+"/approve", managerST, approve), 303)
	if d := store.distributions["ST"][0]; d.Status != "APPROVED" || d.AssemblyRef != "BB-01/2027" || d.CheckedByName != "Kiem Soat Vien" {
		t.Errorf("distribution = %+v", d)
	}
	if len(core.audits) != 1 || core.audits[0].op != "DISTRIBUTION_APPROVED" {
		t.Errorf("audits = %+v", core.audits)
	}
	// The member's benefit slip.
	core.households = []Household{{ID: "hh1", Name: "Hộ Ba"}}
	contains(t, do(server, "GET", "/mine", farmerST, nil), "Phiếu lợi ích HTX", "60.000.000 đ", "300.000.000 đ")
}

func TestThePreparerCannotCheckTheirOwnDistribution(t *testing.T) {
	server, store, core := ledgerFixture(t)
	distributionYear(t, server)
	// An accountant who is also on the board prepares: they may not check it.
	core.households = append(core.households, Household{ID: "hh4", Name: "Hộ Kế Toán", KeycloakUserID: "u4"})
	mustStatus(t, do(server, "POST", "/supervisors", managerST, url.Values{"household_id": {"hh4"}}), 303)
	mustStatus(t, do(server, "POST", "/distributions", accountantST, url.Values{"fiscal_year": {"2026"}, "fund_pct": {"0"}}), 303)
	d := store.distributions["ST"][0]
	mustStatus(t, do(server, "POST", "/distributions/"+d.ID+"/check", accountantST, url.Values{}), 409)
	if store.distributions["ST"][0].Status != "DRAFT" {
		t.Error("the preparer checked their own distribution")
	}
	// A draft can be discarded and computed again.
	mustStatus(t, do(server, "POST", "/distributions/"+d.ID+"/discard", accountantST, url.Values{}), 303)
	mustStatus(t, do(server, "POST", "/distributions", accountantST, url.Values{"fiscal_year": {"2026"}, "fund_pct": {"25"}}), 303)
	if store.distributions["ST"][0].DistributableVND != 75_000_000 {
		t.Errorf("recomputed = %+v", store.distributions["ST"][0])
	}
}

func TestTheManagerCannotNameThemselfToTheBoard(t *testing.T) {
	server, store, core := ledgerFixture(t)
	core.households = append(core.households, Household{ID: "hh9", Name: "Hộ Trưởng HTX", KeycloakUserID: "u1"})
	mustStatus(t, do(server, "POST", "/supervisors", managerST, url.Values{"household_id": {"hh9"}}), 422)
	mustStatus(t, do(server, "POST", "/supervisors", accountantST, url.Values{"household_id": {"hh5"}}), 403)
	if len(store.supervisors["ST"]) != 0 {
		t.Error("board")
	}
	mustStatus(t, do(server, "POST", "/supervisors", managerST, url.Values{"household_id": {"hh5"}}), 303)
	mustStatus(t, do(server, "POST", "/supervisors/remove", managerST, url.Values{"user_id": {"u5"}}), 303)
	if len(store.supervisors["ST"]) != 0 {
		t.Error("remove")
	}
}

func TestEveryPageRenders(t *testing.T) {
	server, _, _ := ledgerFixture(t)
	distributionYear(t, server)
	for _, path := range []string{"/postings", "/settlements", "/supervisors", "/distributions"} {
		rec := do(server, "GET", path, managerST, nil)
		mustStatus(t, rec, 200)
		if strings.Contains(rec.Body.String(), `role="alert"`) {
			t.Errorf("%s shows an error", path)
		}
	}
}

func TestOnlyAPositiveNetIsLate(t *testing.T) {
	server, store, _ := ledgerFixture(t)
	mustStatus(t, do(server, "POST", "/settlements", managerST, url.Values{"household_id": {"hh2"}, "season_code": {"V1"}, "sales_vnd": {"10"}, "principal_vnd": {"40"}}), 303)
	mustStatus(t, do(server, "POST", "/settlements", managerST, url.Values{"household_id": {"hh1"}, "season_code": {"V1"}, "sales_vnd": {"40"}}), 303)
	for _, st := range store.settlements["ST"] {
		mustStatus(t, do(server, "POST", "/settlements/"+st.ID+"/issue", managerST, url.Values{}), 303)
	}
	server.cfg.Now = func() time.Time { return testNow.AddDate(0, 0, 10) }
	page := do(server, "GET", "/settlements", managerST, nil)
	if strings.Count(page.Body.String(), "Quá 7 ngày") != 1 {
		t.Error("the shortfall (the member owes) is marked late as if the cooperative had to pay it")
	}
}

func TestIssuingWaitsForTheAuditEvent(t *testing.T) {
	server, store, core := ledgerFixture(t)
	mustStatus(t, do(server, "POST", "/settlements", accountantST, url.Values{"household_id": {"hh1"}, "season_code": {"V1"}, "sales_vnd": {"1000"}}), 303)
	id := store.settlements["ST"][0].ID
	core.failAudit = errNoCore
	rec := do(server, "POST", "/settlements/"+id+"/issue", accountantST, url.Values{})
	mustStatus(t, rec, 502)
	contains(t, rec, "chuỗi kiểm toán")
	if st := store.settlements["ST"][0]; st.Status != "DRAFT" || st.DueOn != nil {
		t.Fatalf("issued without its audit event: %+v", st)
	}
	core.failAudit = nil
	mustStatus(t, do(server, "POST", "/settlements/"+id+"/issue", accountantST, url.Values{}), 303)
	if st := store.settlements["ST"][0]; st.Status != "ISSUED" || len(core.audits) != 1 {
		t.Errorf("settlement = %+v, audits = %d", st, len(core.audits))
	}
}
