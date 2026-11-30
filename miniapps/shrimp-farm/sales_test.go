// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestWeightsPricesAndPercentagesAreWholeNumbers(t *testing.T) {
	for in, want := range map[string]int64{"520": 520000, "520,5": 520500, "520.5": 520500, "0,001": 1, "1250,125": 1250125} {
		if got, ok := parseGrams(in); !ok || got != want {
			t.Errorf("parseGrams(%q) = %d, %v; want %d", in, got, ok, want)
		}
	}
	for _, bad := range []string{"", "1.250,5", "-1", "1,2345", "abc", "1e3"} {
		if _, ok := parseGrams(bad); ok {
			t.Errorf("parseGrams(%q) was accepted", bad)
		}
	}
	for in, want := range map[string]int{"": 0, "5": 50, "5,5": 55, "12.3": 123} {
		if got, ok := parsePctX10(in); !ok || got != want {
			t.Errorf("parsePctX10(%q) = %d, %v", in, got, ok)
		}
	}
	for in, want := range map[string]int64{"185000": 185000, "185.000": 185000, "1 250 000": 1250000} {
		if got, ok := parsePrice(in); !ok || got != want {
			t.Errorf("parsePrice(%q) = %d, %v", in, got, ok)
		}
	}
	if _, ok := parsePrice("185,5"); ok {
		t.Error("a price with decimals was accepted")
	}
	// 250,5 kg less 5 % ice is 237,975 kg; at 185.000 đ/kg that is 44.025.375 đ exactly.
	net := netGrams(250500, 50)
	if net != 237975 || amountVND(net, 185000) != 44025375 {
		t.Errorf("net = %d, amount = %d", net, amountVND(net, 185000))
	}
	if kgText(1250500) != "1.250,5 kg" || kgText(237975) != "237,975 kg" || kgText(520000) != "520 kg" {
		t.Errorf("kgText: %q %q %q", kgText(1250500), kgText(237975), kgText(520000))
	}
	if moneyText(44025375) != "44.025.375 đ" || pctText(55) != "5,5 %" || pctText(50) != "5 %" {
		t.Error("money or percent text")
	}
}

// salesFixture: ponds A1 (hh1, the farmer's) and A2 (hh2) with no withdrawal, B1 inside a withdrawal until 5 Dec.
func salesFixture(t *testing.T) (*Server, *fakeStore, *fakeCore) {
	t.Helper()
	server, store, core := healthFixture(t)
	until := day(2026, 12, 5)
	p := store.ponds["ST"]["B1"]
	p.WithdrawalUntil = &until
	store.ponds["ST"]["B1"] = p
	return server, store, core
}

func scheduleForm(pond, on string) url.Values {
	return url.Values{"pond_code": {pond}, "planned_on": {on}, "expected_kg": {"500"}, "expected_size": {"50"}}
}

func TestRedLockRefusesAScheduleInsideTheWithdrawal(t *testing.T) {
	server, store, _ := salesFixture(t)
	rec := do(server, "POST", "/harvest-schedules", officerST, scheduleForm("B1", "2026-12-05"))
	mustStatus(t, rec, 409)
	contains(t, rec, "Khoá đỏ", "05/12/2026")
	mustStatus(t, do(server, "POST", "/harvest-schedules", officerST, scheduleForm("B1", "2026-12-06")), 303)
	mustStatus(t, do(server, "POST", "/harvest-schedules", officerST, scheduleForm("A1", "2026-11-29")), 422) // in the past
	mustStatus(t, do(server, "POST", "/harvest-schedules", farmerST, scheduleForm("A1", "2026-12-10")), 403)
	if len(store.sched["ST"]) != 1 {
		t.Errorf("schedules = %+v", store.sched["ST"])
	}
}

// awardedLot builds a lot of A1 and A2 awarded to "Thương lái Tư" with a band 40 to 60 con/kg at 185.000 đ.
func awardedLot(t *testing.T, server *Server, store *fakeStore) string {
	t.Helper()
	mustStatus(t, do(server, "POST", "/harvest-schedules", officerST, scheduleForm("A1", "2026-12-10")), 303)
	mustStatus(t, do(server, "POST", "/harvest-schedules", officerST, scheduleForm("A2", "2026-12-10")), 303)
	ids := url.Values{"title": {"Lô K1"}, "harvest_on": {"2026-12-10"}, "schedule_id": {store.sched["ST"][0].ID, store.sched["ST"][1].ID}}
	mustStatus(t, do(server, "POST", "/lots", officerST, ids), 303)
	lot := store.rfqs["ST"][0].ID
	for _, q := range []url.Values{
		{"buyer_name": {"Thương lái Tư"}, "size_from": {"40"}, "size_to": {"60"}, "price": {"185.000"}},
		{"buyer_name": {"Thương lái Tư"}, "size_from": {"61"}, "size_to": {"80"}, "price": {"160000"}},
		{"buyer_name": {"Vựa Năm"}, "size_from": {"40"}, "size_to": {"60"}, "price": {"180000"}},
	} {
		mustStatus(t, do(server, "POST", "/lots/"+lot+"/quotes", officerST, q), 303)
	}
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/award", officerST, url.Values{"buyer_name": {"Thương lái Tư"}}), 403) // the manager decides
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/award", managerST, url.Values{"buyer_name": {"Thương lái Tư"}}), 303)
	return lot
}

func ticketForm(pond, gross, ice, size string) url.Values {
	return url.Values{"pond_code": {pond}, "gross_kg": {gross}, "ice_pct": {ice}, "size_per_kg": {size}}
}

func TestAJointLotGoesFromQuotesToTraceableLots(t *testing.T) {
	server, store, core := salesFixture(t)
	lot := awardedLot(t, server, store)
	if s := store.sched["ST"][0].Status; s != "OFFERED" {
		t.Errorf("schedule state = %s", s)
	}
	// The price comes from the awarded buyer's band for the counted size.
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets", officerST, ticketForm("A1", "250,5", "5", "52")), 303)
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets", officerST, ticketForm("A2", "100", "0", "70")), 303)
	a1, a2 := store.tickets["ST"][0], store.tickets["ST"][1]
	if a1.NetG != 237975 || a1.PriceVNDPerKg != 185000 || a1.AmountVND != 44025375 || a2.PriceVNDPerKg != 160000 || len(a1.BuyerToken) != 32 {
		t.Fatalf("tickets = %+v / %+v", a1, a2)
	}
	// Dual-Confirm Gate: closing waits for both sides of every live ticket.
	rec := do(server, "POST", "/lots/"+lot+"/close", officerST, url.Values{})
	mustStatus(t, rec, 409)
	contains(t, rec, "Xác nhận kép")
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets/"+a1.ID+"/confirm", farmerST, url.Values{}), 303)  // the farmer of A1
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets/"+a2.ID+"/confirm", farmerST, url.Values{}), 403)  // not their pond
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets/"+a2.ID+"/confirm", officerST, url.Values{}), 303) // on behalf
	if !store.tickets["ST"][1].MemberOnBehalf || store.tickets["ST"][0].MemberOnBehalf {
		t.Error("on behalf is wrong")
	}
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/close", officerST, url.Values{}), 409) // the buyer has not confirmed
	// The buyer confirms through the ticket's own address, without an account.
	page := do(server, "GET", "/public/ST/ticket/"+a1.BuyerToken, "", nil)
	mustStatus(t, page, 200)
	contains(t, page, "237,975 kg", "44.025.375 đ", "Tôi xác nhận")
	lacks(t, page, "Hộ Ba", "Can Bo")
	mustStatus(t, do(server, "POST", "/public/ST/ticket/"+a1.BuyerToken, "", url.Values{}), 303)
	mustStatus(t, do(server, "POST", "/public/ST/ticket/"+a2.BuyerToken, "", url.Values{}), 303)
	contains(t, do(server, "GET", "/public/ST/ticket/"+a1.BuyerToken, "", nil), "Bạn đã xác nhận")
	// Closing makes one traceable lot per pond, in the audit chain.
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/close", officerST, url.Values{}), 303)
	if store.rfqs["ST"][0].Status != "CLOSED" || len(store.harvests["ST"]) != 2 || len(core.audits) != 2 {
		t.Fatalf("lot = %+v, harvests = %+v, audits = %d", store.rfqs["ST"][0], store.harvests["ST"], len(core.audits))
	}
	h := store.harvests["ST"][0]
	if h.PondCode != "A1" || h.WeightKg != 237.975 || h.SizePerKg != 52 || h.RfqID != lot || !h.HarvestedOn.Equal(day(2026, 11, 30)) {
		t.Errorf("harvest = %+v", h)
	}
	if store.sched["ST"][0].Status != "SOLD" {
		t.Error("the schedules are not sold")
	}
}

func TestClosingAgainAfterAnAuditFailureMakesNoSecondLot(t *testing.T) {
	server, store, core := salesFixture(t)
	lot := awardedLot(t, server, store)
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets", officerST, ticketForm("A1", "100", "0", "50")), 303)
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets", officerST, ticketForm("A2", "100", "0", "50")), 303)
	for _, tk := range store.tickets["ST"] {
		mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets/"+tk.ID+"/confirm", officerST, url.Values{}), 303)
		mustStatus(t, do(server, "POST", "/public/ST/ticket/"+tk.BuyerToken, "", url.Values{}), 303)
	}
	core.failAudit = errNoCore
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/close", officerST, url.Values{}), 502)
	core.failAudit = nil
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/close", officerST, url.Values{}), 303)
	if len(store.harvests["ST"]) != 2 {
		t.Errorf("harvests = %d, want one per pond", len(store.harvests["ST"]))
	}
}

func TestRedLockRefusesWeighingAndClosingInsideTheWithdrawal(t *testing.T) {
	server, store, _ := salesFixture(t)
	lot := awardedLot(t, server, store)
	until := day(2026, 12, 1)
	p := store.ponds["ST"]["A1"]
	p.WithdrawalUntil = &until // a drug was written after the lot was made
	store.ponds["ST"]["A1"] = p
	rec := do(server, "POST", "/lots/"+lot+"/tickets", officerST, ticketForm("A1", "100", "0", "50"))
	mustStatus(t, rec, 409)
	contains(t, rec, "Khoá đỏ", "Chưa được cân bán")
	// A ticket written before the drug still cannot be closed.
	p.WithdrawalUntil = nil
	store.ponds["ST"]["A1"] = p
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets", officerST, ticketForm("A1", "100", "0", "50")), 303)
	tk := store.tickets["ST"][0]
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets/"+tk.ID+"/confirm", officerST, url.Values{}), 303)
	mustStatus(t, do(server, "POST", "/public/ST/ticket/"+tk.BuyerToken, "", url.Values{}), 303)
	p.WithdrawalUntil = &until
	store.ponds["ST"]["A1"] = p
	rec = do(server, "POST", "/lots/"+lot+"/close", officerST, url.Values{})
	mustStatus(t, rec, 409)
	contains(t, rec, "Khoá đỏ")
	if len(store.harvests["ST"]) != 0 {
		t.Error("a lot was made inside the withdrawal")
	}
}

func TestTicketNeedsAPriceForItsSizeAndAPondOfTheLot(t *testing.T) {
	server, store, _ := salesFixture(t)
	lot := awardedLot(t, server, store)
	rec := do(server, "POST", "/lots/"+lot+"/tickets", officerST, ticketForm("A1", "100", "0", "90"))
	mustStatus(t, rec, 422)
	contains(t, rec, "chưa báo giá cho cỡ 90")
	for _, f := range []url.Values{ticketForm("B1", "100", "0", "50"), ticketForm("A1", "0", "0", "50"), ticketForm("A1", "100", "31", "50"), ticketForm("A1", "100", "0", "0")} {
		mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets", officerST, f), 422)
	}
	if len(store.tickets["ST"]) != 0 {
		t.Errorf("tickets = %+v", store.tickets["ST"])
	}
}

func TestQuotesAndAwardRules(t *testing.T) {
	server, store, _ := salesFixture(t)
	mustStatus(t, do(server, "POST", "/harvest-schedules", officerST, scheduleForm("A1", "2026-12-10")), 303)
	mustStatus(t, do(server, "POST", "/lots", officerST, url.Values{"title": {"Lô"}, "harvest_on": {"2026-12-10"}, "schedule_id": {store.sched["ST"][0].ID}}), 303)
	// A schedule is offered in one lot only.
	mustStatus(t, do(server, "POST", "/lots", officerST, url.Values{"title": {"Lô 2"}, "harvest_on": {"2026-12-10"}, "schedule_id": {store.sched["ST"][0].ID}}), 409)
	lot := store.rfqs["ST"][0].ID
	q := url.Values{"buyer_name": {"Tư"}, "size_from": {"40"}, "size_to": {"60"}, "price": {"185000"}}
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/quotes", officerST, q), 303)
	q.Set("size_from", "55")
	q.Set("size_to", "70")
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/quotes", officerST, q), 409) // overlaps the buyer's own band
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/award", managerST, url.Values{"buyer_name": {"Không báo giá"}}), 422)
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/award", managerST, url.Values{"buyer_name": {"Tư"}}), 303)
	q.Set("size_from", "71")
	q.Set("size_to", "80")
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/quotes", officerST, q), 409) // no quote after the award
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/award", managerST, url.Values{"buyer_name": {"Tư"}}), 409)
}

func TestAConfirmedTicketCannotBeVoided(t *testing.T) {
	server, store, _ := salesFixture(t)
	lot := awardedLot(t, server, store)
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets", officerST, ticketForm("A1", "100", "0", "50")), 303)
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets", officerST, ticketForm("A1", "90", "0", "50")), 303)
	wrong, right := store.tickets["ST"][0], store.tickets["ST"][1]
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets/"+wrong.ID+"/void", officerST, url.Values{}), 303)
	mustStatus(t, do(server, "GET", "/public/ST/ticket/"+wrong.BuyerToken, "", nil), 404) // a void ticket's address is dead
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets/"+right.ID+"/confirm", officerST, url.Values{}), 303)
	mustStatus(t, do(server, "POST", "/public/ST/ticket/"+right.BuyerToken, "", url.Values{}), 303)
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets/"+right.ID+"/void", officerST, url.Values{}), 409)
	// The void ticket does not hold the close back.
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/close", officerST, url.Values{}), 303)
	if h := store.harvests["ST"]; len(h) != 1 || h[0].WeightKg != 90 {
		t.Errorf("harvests = %+v", h)
	}
}

func TestBuyerAddressRefusesWrongTokensAndCooperatives(t *testing.T) {
	server, store, _ := salesFixture(t)
	lot := awardedLot(t, server, store)
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets", officerST, ticketForm("A1", "100", "0", "50")), 303)
	token := store.tickets["ST"][0].BuyerToken
	mustStatus(t, do(server, "GET", "/public/TC/ticket/"+token, "", nil), 404)
	mustStatus(t, do(server, "GET", "/public/ST/ticket/"+strings.Repeat("0", 32), "", nil), 404)
	mustStatus(t, do(server, "GET", "/public/ST/ticket/short", "", nil), 404)
}

func TestFarmerSeesOnlyLotsAndTicketsOfTheirPonds(t *testing.T) {
	server, store, _ := salesFixture(t)
	lot := awardedLot(t, server, store)
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets", officerST, ticketForm("A1", "111", "0", "50")), 303)
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets", officerST, ticketForm("A2", "222", "0", "50")), 303)
	rec := do(server, "GET", "/lots/"+lot, farmerST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "111 kg", "185.000 đ/kg", "Vựa Năm") // quotes are public to the lot's members
	lacks(t, rec, "222 kg", "Lập phiếu cân", "Mã QR cho thương lái")
	// A lot without the farmer's pond is not shown to them.
	mustStatus(t, do(server, "POST", "/harvest-schedules", officerST, scheduleForm("B1", "2026-12-10")), 303) // after the withdrawal
	b1 := store.sched["ST"][len(store.sched["ST"])-1].ID
	mustStatus(t, do(server, "POST", "/lots", officerST, url.Values{"title": {"Lô tuyến K2"}, "harvest_on": {"2026-12-10"}, "schedule_id": {b1}}), 303)
	other := store.rfqs["ST"][1].ID
	mustStatus(t, do(server, "GET", "/lots/"+other, farmerST, nil), 404)
	list := do(server, "GET", "/lots", farmerST, nil)
	contains(t, list, "Lô K1")
	lacks(t, list, "Lô tuyến K2")
	_ = context.Background()
}

func TestTicketQRPageDrawsTheBuyersAddress(t *testing.T) {
	server, store, _ := salesFixture(t)
	lot := awardedLot(t, server, store)
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets", officerST, ticketForm("A1", "100", "0", "50")), 303)
	tk := store.tickets["ST"][0]
	contains(t, do(server, "GET", "/lots/"+lot, officerST, nil), "Mã QR cho thương lái")
	rec := do(server, "GET", "/lots/"+lot+"/tickets/"+tk.ID+"/qr", officerST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "<svg", "/public/ST/ticket/"+tk.BuyerToken, "100 kg")
	mustStatus(t, do(server, "GET", "/lots/"+lot+"/tickets/"+tk.ID+"/qr", farmerST, nil), 403)
}

func TestRedLockRefusesOfferingAPondDruggedAfterItsSchedule(t *testing.T) {
	server, store, _ := salesFixture(t)
	mustStatus(t, do(server, "POST", "/harvest-schedules", officerST, scheduleForm("A1", "2026-12-10")), 303)
	mustStatus(t, do(server, "POST", "/harvest-schedules", officerST, scheduleForm("A2", "2026-12-10")), 303)
	until := day(2026, 12, 10)
	p := store.ponds["ST"]["A1"]
	p.WithdrawalUntil = &until // a drug was written after the schedule
	store.ponds["ST"]["A1"] = p
	ids := []string{store.sched["ST"][0].ID, store.sched["ST"][1].ID}
	rec := do(server, "POST", "/lots", officerST, url.Values{"title": {"Lô K1"}, "harvest_on": {"2026-12-10"}, "schedule_id": ids})
	mustStatus(t, rec, 409)
	contains(t, rec, "Khoá đỏ", "ao A1", "10/12/2026", "Chưa được chào bán")
	if len(store.rfqs["ST"]) != 0 || store.sched["ST"][0].Status != "PLANNED" || store.sched["ST"][1].Status != "PLANNED" {
		t.Fatal("a lot was offered with a pond inside its withdrawal")
	}
	// The day after the withdrawal the lot may be offered.
	mustStatus(t, do(server, "POST", "/lots", officerST, url.Values{"title": {"Lô K1"}, "harvest_on": {"2026-12-11"}, "schedule_id": ids}), 303)
}

func TestRedLockRefusesClosingALotDatedInsideTheWithdrawal(t *testing.T) {
	server, store, _ := salesFixture(t)
	lot := awardedLot(t, server, store) // dated 10 Dec
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets", officerST, ticketForm("A1", "100", "0", "50")), 303)
	tk := store.tickets["ST"][0]
	mustStatus(t, do(server, "POST", "/lots/"+lot+"/tickets/"+tk.ID+"/confirm", officerST, url.Values{}), 303)
	mustStatus(t, do(server, "POST", "/public/ST/ticket/"+tk.BuyerToken, "", url.Values{}), 303)
	// Closed on 12 Dec, after the withdrawal ended on 10 Dec, but the lot is dated 10 Dec, inside it.
	until := day(2026, 12, 10)
	p := store.ponds["ST"]["A1"]
	p.WithdrawalUntil = &until
	store.ponds["ST"]["A1"] = p
	server.cfg.Now = func() time.Time { return day(2026, 12, 12).Add(3 * time.Hour) }
	rec := do(server, "POST", "/lots/"+lot+"/close", officerST, url.Values{})
	mustStatus(t, rec, 409)
	contains(t, rec, "Khoá đỏ", "Chưa được đóng lô bán")
	if len(store.harvests["ST"]) != 0 {
		t.Error("a lot dated inside the withdrawal was closed")
	}
}
