// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/url"
	"strings"
	"testing"
)

// financeFixture: pool 1.000.000.000 đ at 5 %, households hh1 (account of the farmer token) and hh2, an awarded purchase
// of feed at 500.000 đ a bag.
func financeFixture(t *testing.T) (*Server, *fakeStore, *fakeCore, string) {
	t.Helper()
	server, store, core := newTestServer(t)
	core.households = []Household{{ID: "hh1", Name: "Hộ Ba"}, {ID: "hh2", Name: "Hộ Năm"}}
	mustStatus(t, do(server, "POST", "/pool", managerST, url.Values{"equity_pool_vnd": {"1.000.000.000"}, "max_member_pct": {"5"}, "max_overdue_pct": {"5"}}), 303)
	mustStatus(t, do(server, "POST", "/purchases", officerST, url.Values{"item_name": {"Thức ăn số 2"}, "unit": {"bao"}}), 303)
	purchase := store.purchases["ST"][0].ID
	for _, q := range []url.Values{{"supplier_name": {"Đại lý A"}, "unit_price_vnd": {"520.000"}}, {"supplier_name": {"Đại lý B"}, "unit_price_vnd": {"500.000"}}} {
		mustStatus(t, do(server, "POST", "/purchases/"+purchase+"/quotes", officerST, q), 303)
	}
	mustStatus(t, do(server, "POST", "/purchases/"+purchase+"/award", officerST, url.Values{"quote_id": {store.quotes["ST"][1].ID}}), 403)
	mustStatus(t, do(server, "POST", "/purchases/"+purchase+"/award", managerST, url.Values{"quote_id": {store.quotes["ST"][1].ID}}), 303)
	return server, store, core, purchase
}

func contractForm(household, limit string) url.Values {
	return url.Values{"household_id": {household}, "season_code": {"2027-V1"}, "limit_vnd": {limit}, "interest_pct": {"6"}, "due_on": {"2027-03-31"}}
}

func TestFromContractToDisbursementToRepayment(t *testing.T) {
	server, store, core, purchase := financeFixture(t)
	mustStatus(t, do(server, "POST", "/contracts", accountantST, contractForm("hh1", "40.000.000")), 303)
	c := store.contracts["ST"][0]
	if c.HouseholdName != "Hộ Ba" || c.LimitVND != 40_000_000 || c.InterestBP != 600 || !c.DueOn.Equal(day(2027, 3, 31)) {
		t.Fatalf("contract = %+v", c)
	}
	// 20 bags at the awarded 500.000 đ.
	mustStatus(t, do(server, "POST", "/deliveries", officerST, url.Values{"purchase_id": {purchase}, "contract_id": {c.ID}, "quantity": {"20"}}), 303)
	d := store.deliveries["ST"][0]
	if d.AmountVND != 10_000_000 || d.UnitPriceVND != 500_000 || d.Status != "PENDING" {
		t.Fatalf("delivery = %+v", d)
	}
	// Not debt yet.
	contains(t, do(server, "GET", "/contracts", accountantST, nil), "10.000.000 đ") // pending column
	// Only the member confirms: the office cannot, another household cannot.
	mustStatus(t, do(server, "POST", "/deliveries/"+d.ID+"/confirm", managerST, url.Values{}), 403)
	core.households = []Household{{ID: "hh2", Name: "Hộ Năm"}} // what another farmer's token reads
	mustStatus(t, do(server, "POST", "/deliveries/"+d.ID+"/confirm", farmerST, url.Values{}), 403)
	core.households = []Household{{ID: "hh1", Name: "Hộ Ba"}}
	page := do(server, "GET", "/mine", farmerST, nil)
	contains(t, page, "Thức ăn số 2", "10.000.000 đ", "Tôi đã nhận đủ hàng")
	mustStatus(t, do(server, "POST", "/deliveries/"+d.ID+"/confirm", farmerST, url.Values{}), 303)
	if store.deliveries["ST"][0].Status != "CONFIRMED" || len(core.audits) != 1 || core.audits[0].op != "LOAN_DISBURSED" ||
		core.audits[0].subject != "loan:"+c.ID || core.audits[0].who.Authorization != farmerST {
		t.Fatalf("delivery = %+v, audits = %+v", store.deliveries["ST"][0], core.audits)
	}
	mustStatus(t, do(server, "POST", "/deliveries/"+d.ID+"/confirm", farmerST, url.Values{}), 409) // once
	mustStatus(t, do(server, "POST", "/deliveries/"+d.ID+"/void", officerST, url.Values{}), 409)   // a disbursement is not voided
	// Repayment, at most what is owed.
	rp := url.Values{"contract_id": {c.ID}, "amount_vnd": {"10.000.001"}, "paid_on": {"2026-11-30"}}
	mustStatus(t, do(server, "POST", "/repayments", accountantST, rp), 409)
	rp.Set("amount_vnd", "4.000.000")
	mustStatus(t, do(server, "POST", "/repayments", officerST, rp), 403)
	mustStatus(t, do(server, "POST", "/repayments", accountantST, rp), 303)
	if len(core.audits) != 2 || core.audits[1].op != "LOAN_REPAID" {
		t.Errorf("audits = %+v", core.audits)
	}
	contains(t, do(server, "GET", "/mine", farmerST, nil), "6.000.000 đ") // outstanding
}

func TestGatesAnswerOnThePages(t *testing.T) {
	server, store, _, purchase := financeFixture(t)
	// The limit of a contract may not pass the member cap (50 M).
	rec := do(server, "POST", "/contracts", managerST, contractForm("hh1", "50.000.001"))
	mustStatus(t, rec, 409)
	contains(t, rec, "trần cho vay mỗi thành viên", "50.000.000 đ")
	mustStatus(t, do(server, "POST", "/contracts", managerST, contractForm("hh1", "50.000.000")), 303)
	c := store.contracts["ST"][0]
	mustStatus(t, do(server, "POST", "/deliveries", officerST, url.Values{"purchase_id": {purchase}, "contract_id": {c.ID}, "quantity": {"100"}}), 303) // 50 M
	rec = do(server, "POST", "/deliveries", officerST, url.Values{"purchase_id": {purchase}, "contract_id": {c.ID}, "quantity": {"1"}})
	mustStatus(t, rec, 409)
	if len(store.deliveries["ST"]) != 1 {
		t.Error("a delivery over the cap was written")
	}
	// A void pending delivery gives the room back.
	mustStatus(t, do(server, "POST", "/deliveries/"+store.deliveries["ST"][0].ID+"/void", officerST, url.Values{}), 303)
	mustStatus(t, do(server, "POST", "/deliveries", officerST, url.Values{"purchase_id": {purchase}, "contract_id": {c.ID}, "quantity": {"1"}}), 303)
}

func TestTheConfirmationRunsTheGatesAgainAndTheAuditDecides(t *testing.T) {
	server, store, core, purchase := financeFixture(t)
	mustStatus(t, do(server, "POST", "/contracts", managerST, contractForm("hh1", "40.000.000")), 303)
	c := store.contracts["ST"][0]
	mustStatus(t, do(server, "POST", "/deliveries", officerST, url.Values{"purchase_id": {purchase}, "contract_id": {c.ID}, "quantity": {"60"}}), 303) // 30 M
	d := store.deliveries["ST"][0]
	// The manager shrinks the pool before the member confirms: 30 M is now over 5 % of 500 M (25 M).
	mustStatus(t, do(server, "POST", "/pool", managerST, url.Values{"equity_pool_vnd": {"500.000.000"}, "max_member_pct": {"5"}, "max_overdue_pct": {"5"}}), 303)
	mustStatus(t, do(server, "POST", "/deliveries/"+d.ID+"/confirm", farmerST, url.Values{}), 409)
	mustStatus(t, do(server, "POST", "/pool", managerST, url.Values{"equity_pool_vnd": {"1.000.000.000"}, "max_member_pct": {"5"}, "max_overdue_pct": {"5"}}), 303)
	core.failAudit = errNoCore
	mustStatus(t, do(server, "POST", "/deliveries/"+d.ID+"/confirm", farmerST, url.Values{}), 502)
	if store.deliveries["ST"][0].Status != "PENDING" {
		t.Fatal("a disbursement counted without its audit event")
	}
	core.failAudit = nil
	mustStatus(t, do(server, "POST", "/deliveries/"+d.ID+"/confirm", farmerST, url.Values{}), 303)
}

func TestPoolCapsCannotPassFivePercent(t *testing.T) {
	server, store, _ := newTestServer(t)
	for _, f := range []url.Values{
		{"equity_pool_vnd": {"1000000"}, "max_member_pct": {"5,01"}, "max_overdue_pct": {"5"}},
		{"equity_pool_vnd": {"1000000"}, "max_member_pct": {"5"}, "max_overdue_pct": {"6"}},
		{"equity_pool_vnd": {"1000000"}, "max_member_pct": {"0"}, "max_overdue_pct": {"5"}},
		{"equity_pool_vnd": {"0"}, "max_member_pct": {"5"}, "max_overdue_pct": {"5"}},
	} {
		mustStatus(t, do(server, "POST", "/pool", managerST, f), 422)
	}
	mustStatus(t, do(server, "POST", "/pool", accountantST, url.Values{"equity_pool_vnd": {"1000000"}, "max_member_pct": {"5"}, "max_overdue_pct": {"5"}}), 403)
	if len(store.pools) != 0 {
		t.Errorf("pools = %+v", store.pools)
	}
	mustStatus(t, do(server, "POST", "/pool", managerST, url.Values{"equity_pool_vnd": {"1000000"}, "max_member_pct": {"4,5"}, "max_overdue_pct": {"3"}}), 303)
	if p := store.pools["ST"]; p.MaxMemberBP != 450 || p.MaxOverdueBP != 300 {
		t.Errorf("pool = %+v", p)
	}
}

func TestContractNeedsAPoolAHouseholdOfTheCooperativeAndOneContractPerSeason(t *testing.T) {
	server, store, core := newTestServer(t)
	core.households = []Household{{ID: "hh1", Name: "Hộ Ba"}}
	mustStatus(t, do(server, "POST", "/contracts", managerST, contractForm("hh1", "1.000.000")), 409) // no pool yet
	_ = store.SavePool(context.Background(), "ST", pool5)
	mustStatus(t, do(server, "POST", "/contracts", managerST, contractForm("hh-other", "1.000.000")), 422)
	mustStatus(t, do(server, "POST", "/contracts", managerST, contractForm("hh1", "1.000.000")), 303)
	mustStatus(t, do(server, "POST", "/contracts", managerST, contractForm("hh1", "1.000.000")), 409)
	core.failHouseholds = errNoCore
	f := contractForm("hh1", "1.000.000")
	f.Set("season_code", "2027-V2")
	mustStatus(t, do(server, "POST", "/contracts", managerST, f), 502)
	for _, bad := range []url.Values{
		{"household_id": {"hh1"}, "season_code": {"vụ 1"}, "limit_vnd": {"1000"}, "interest_pct": {"6"}, "due_on": {"2027-03-31"}},
		{"household_id": {"hh1"}, "season_code": {"V3"}, "limit_vnd": {"1000"}, "interest_pct": {"6"}, "due_on": {"2026-11-30"}},
		{"household_id": {"hh1"}, "season_code": {"V3"}, "limit_vnd": {"1000"}, "interest_pct": {"101"}, "due_on": {"2027-03-31"}},
	} {
		mustStatus(t, do(server, "POST", "/contracts", managerST, bad), 422)
	}
	mustStatus(t, do(server, "POST", "/contracts", officerST, contractForm("hh1", "1.000")), 403)
}

func TestRolesAndTheFarmersOwnPage(t *testing.T) {
	server, store, core, purchase := financeFixture(t)
	mustStatus(t, do(server, "POST", "/contracts", managerST, contractForm("hh1", "10.000.000")), 303)
	mustStatus(t, do(server, "POST", "/contracts", managerST, contractForm("hh2", "10.000.000")), 303)
	for _, c := range store.contracts["ST"] {
		mustStatus(t, do(server, "POST", "/deliveries", officerST, url.Values{"purchase_id": {purchase}, "contract_id": {c.ID}, "quantity": {"2"}}), 303)
	}
	core.households = []Household{{ID: "hh1", Name: "Hộ Ba"}}
	page := do(server, "GET", "/mine", farmerST, nil)
	mustStatus(t, page, 200)
	if strings.Count(page.Body.String(), "Tôi đã nhận đủ hàng") != 1 {
		t.Error("the farmer sees another household's delivery")
	}
	for _, path := range []string{"/pool", "/contracts", "/purchases", "/deliveries"} {
		mustStatus(t, do(server, "GET", path, farmerST, nil), 403)
	}
	mustStatus(t, do(server, "GET", "/mine", managerST, nil), 403)
	// Agent and executor tokens are refused outright.
	agent := userToken("a", "agent", "ST", "agent", "manager")
	mustStatus(t, do(server, "GET", "/pool", agent, nil), 401)
	mustStatus(t, do(server, "GET", "/pool", "", nil), 401)
}

func TestEveryPageRenders(t *testing.T) {
	server, store, _, purchase := financeFixture(t)
	mustStatus(t, do(server, "POST", "/contracts", managerST, contractForm("hh1", "10.000.000")), 303)
	_ = store
	for _, path := range []string{"/pool", "/contracts", "/purchases", "/purchases/" + purchase, "/deliveries"} {
		rec := do(server, "GET", path, accountantST, nil)
		mustStatus(t, rec, 200)
		lacks(t, rec, "role=\"alert\"")
	}
	contains(t, do(server, "GET", "/pool", managerST, nil), "1.000.000.000 đ", "50.000.000 đ", "Được phép")
}
