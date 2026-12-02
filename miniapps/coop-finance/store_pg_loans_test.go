// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"testing"
	"time"
)

// Loan events, advances, offsets and balances on the real SQL (FINANCE_TEST_DB_URL, see store_pg_test.go).
func TestPGLoanEventsAdvancesOffsetsAndBalances(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	suffix := time.Now().Format("150405.000")
	a, b := "LA"+suffix[:6]+suffix[7:], "LB"+suffix[:6]+suffix[7:]
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, htx := range []string{a, b} {
		must(store.SavePool(ctx, htx, Pool{EquityVND: 100_000_000_000, MaxMemberBP: 500, MaxOverdueBP: 500, UpdatedByName: "n"}))
	}
	contract, err := store.CreateContract(ctx, a, Contract{HouseholdID: "hh1", HouseholdName: "Hộ Ba", SeasonCode: "V1", LimitVND: 1_000_000_000, InterestBP: 1200,
		DueOn: day(2027, 3, 31), CreatedByName: "n", MemberUserID: "kc-ba"})
	must(err)
	if cs, _ := store.ListContracts(ctx, a); cs[0].MemberUserID != "kc-ba" {
		t.Fatalf("member user = %q", cs[0].MemberUserID)
	}
	purchase, err := store.CreatePurchase(ctx, a, Purchase{ItemName: "Phân", Unit: "bao", CreatedByName: "n"})
	must(err)
	must(store.AddQuote(ctx, a, Quote{PurchaseID: purchase, SupplierName: "B", UnitPriceVND: 1_000_000, CreatedByName: "n"}))
	_, quotes, _, _ := store.GetPurchase(ctx, a, purchase)
	if ok, _ := store.AwardPurchase(ctx, a, purchase, quotes[0].ID); !ok {
		t.Fatal("award")
	}
	today := day(2026, 11, 30)
	pass := func(Pool, []Contract) error { return nil }
	d1, err := store.CreateDelivery(ctx, a, Delivery{PurchaseID: purchase, ContractID: contract, Quantity: 10, UnitPriceVND: 1_000_000, AmountVND: 10_000_000, CreatedByName: "n"}, pass)
	must(err)
	_ = today
	confirmAt := time.Date(2026, 1, 1, 3, 0, 0, 0, time.UTC)
	must(store.ConfirmDelivery(ctx, a, d1, "Hộ Ba", confirmAt, func(Pool, []Contract, Delivery) error { return nil }, func(Delivery) error { return nil }))

	// The disbursement event is in the same transaction: one unsent row with ids and a quantity only.
	events, err := store.UnsentEvents(ctx, a, 10)
	must(err)
	if len(events) != 1 || events[0].Topic != "loan.disbursed" || events[0].Subject != "delivery:"+d1+":confirmed" || len(events[0].Payload) != 5 {
		t.Fatalf("events = %+v", events)
	}
	if other, _ := store.UnsentEvents(ctx, b, 10); len(other) != 0 {
		t.Errorf("another cooperative sees %+v", other)
	}
	must(store.MarkEventSent(ctx, a, events[0].ID, 77))
	if again, _ := store.UnsentEvents(ctx, a, 10); len(again) != 0 {
		t.Errorf("sent event listed again: %+v", again)
	}
	// A failing audit rolls the event back with the confirmation.
	boom := errors.New("audit down")
	d2, _ := store.CreateDelivery(ctx, a, Delivery{PurchaseID: purchase, ContractID: contract, Quantity: 1, UnitPriceVND: 1_000_000, AmountVND: 1_000_000, CreatedByName: "n"}, pass)
	if err := store.ConfirmDelivery(ctx, a, d2, "x", confirmAt, func(Pool, []Contract, Delivery) error { return nil }, func(Delivery) error { return boom }); !errors.Is(err, boom) {
		t.Fatal(err)
	}
	if pending, _ := store.UnsentEvents(ctx, a, 10); len(pending) != 0 {
		t.Errorf("an event of a rolled-back confirmation: %+v", pending)
	}
	if ok, _ := store.VoidDelivery(ctx, a, d2); !ok {
		t.Fatal("void d2")
	}

	// A principal repayment of 4 M on 1 March: the event comes with it.
	must(store.AddRepayment(ctx, a, Repayment{ContractID: contract, AmountVND: 4_000_000, PaidOn: day(2026, 3, 1), RecordedByName: "n"},
		func(cs []Contract) error { return checkRepayment(cs, contract, 4_000_000) }, func(Repayment) error { return nil }))
	if got, _ := store.UnsentEvents(ctx, a, 10); len(got) != 1 || got[0].Topic != "loan.repaid" {
		t.Fatalf("events = %+v", got)
	}
	if cs, _ := store.ListContracts(ctx, a); cs[0].RepaidVND != 4_000_000 || cs[0].Outstanding() != 6_000_000 {
		t.Fatalf("contract = %+v", cs[0])
	}

	// An advance arrives twice (two event ids) and counts once; a repeat of the same event id does nothing.
	adv := EventEffect{Advance: &Advance{LightingID: "L1", HouseholdID: "hh1", AmountVND: 400_000, AdvancedOn: day(2026, 3, 1)}}
	applied, err := store.ReceiveEvent(ctx, a, 1, topicLightingAdvanced, adv, nil)
	must(err)
	again, err := store.ReceiveEvent(ctx, a, 1, topicLightingAdvanced, adv, nil)
	must(err)
	other, err := store.ReceiveEvent(ctx, a, 2, topicLightingAdvanced, adv, nil)
	must(err)
	if !applied || again || !other {
		t.Fatalf("applied %v, repeated %v, new id %v", applied, again, other)
	}
	if seen, _ := store.Received(ctx, a, 1); !seen {
		t.Error("event 1 not recorded")
	}
	if seen, _ := store.Received(ctx, b, 1); seen {
		t.Error("another cooperative has received event 1")
	}
	balances, _ := store.AdvanceBalances(ctx, a)
	if balances["hh1"] != 400_000 || len(balances) != 1 {
		t.Fatalf("advance balances = %+v", balances)
	}
	if list, _ := store.ListAdvances(ctx, a, 10); len(list) != 1 {
		t.Errorf("advances = %+v", list)
	}
	if bal, _ := store.AdvanceBalances(ctx, b); len(bal) != 0 {
		t.Errorf("another cooperative's advances: %+v", bal)
	}

	// Balance on 1 April: 4 M repaid after 59 days, 6 M left for 90 days.
	id, book, err := store.LoanBook(ctx, a, "hh1", "V1")
	must(err)
	bal := computeBalance(book, day(2026, 4, 1))
	want := simpleInterest(4_000_000, 1200, 59) + simpleInterest(6_000_000, 1200, 90)
	if id != contract || bal.PrincipalVND != 6_000_000 || bal.InterestVND != want || bal.AdvancesVND != 400_000 {
		t.Fatalf("balance = %+v, want interest %d", bal, want)
	}
	if id, _, _ := store.LoanBook(ctx, b, "hh1", "V1"); id != "" {
		t.Error("another cooperative reads the contract")
	}

	// An advance repayment is capped at the advances owed and does not touch the principal.
	err = store.AddRepayment(ctx, a, Repayment{ContractID: contract, Kind: kindAdvance, AmountVND: 400_001, PaidOn: day(2026, 3, 2), RecordedByName: "n"},
		func([]Contract) error { return nil }, func(Repayment) error { return nil })
	var gate *GateError
	if !errors.As(err, &gate) {
		t.Fatalf("over-repayment of advances: %v", err)
	}
	must(store.AddRepayment(ctx, a, Repayment{ContractID: contract, Kind: kindAdvance, AmountVND: 150_000, PaidOn: day(2026, 3, 2), RecordedByName: "n"},
		func([]Contract) error { return nil }, func(Repayment) error { return nil }))
	if cs, _ := store.ListContracts(ctx, a); cs[0].Outstanding() != 6_000_000 {
		t.Errorf("an advance repayment lowered the principal: %d", cs[0].Outstanding())
	}

	// The offset asks for more than is owed: it is clamped, written once per settlement, and sends no event.
	sentBefore, _ := store.UnsentEvents(ctx, a, 50)
	offset := EventEffect{Offset: &SettlementOffset{SettlementID: "S1", HouseholdID: "hh1", SeasonCode: "V1", IssuedOn: day(2026, 4, 1),
		Offset: Offset{InterestVND: 9_999_999, PrincipalVND: 99_000_000, AdvancesVND: 9_999_999}}}
	recorded := 0
	apply := func(id int64) bool {
		ok, err := store.ReceiveEvent(ctx, a, id, topicSettlementIssued, offset, func(r Repayment) error {
			recorded++
			if r.Kind != kindOffset || r.SourceRef != "settlement:S1:issued" || r.AmountVND != r.PrincipalVND+r.InterestVND+r.AdvancesVND {
				t.Errorf("offset = %+v", r)
			}
			return nil
		})
		must(err)
		return ok
	}
	if !apply(10) || !apply(11) || recorded != 1 { // the second event id carries the same settlement
		t.Fatalf("recorded %d offsets for one settlement", recorded)
	}
	_, book, _ = store.LoanBook(ctx, a, "hh1", "V1")
	if zero := computeBalance(book, day(2026, 4, 1)); zero != (Balance{}) {
		t.Fatalf("after the offset: %+v", zero)
	}
	if after, _ := store.UnsentEvents(ctx, a, 50); len(after) != len(sentBefore) {
		t.Errorf("the offset announced an event: %+v", after)
	}
	rows, _ := store.ListRepayments(ctx, a, 10)
	offsets := 0
	for _, r := range rows {
		if r.Kind == kindOffset {
			offsets++
			got, found, _ := store.GetRepayment(ctx, a, r.ID)
			if !found || got.HouseholdID != "hh1" || got.SeasonCode != "V1" {
				t.Errorf("repayment read = %+v", got)
			}
			if _, found, _ := store.GetRepayment(ctx, b, r.ID); found {
				t.Error("another cooperative reads the repayment")
			}
		}
	}
	if offsets != 1 {
		t.Errorf("offsets = %d", offsets)
	}
	// A rolled-back event leaves no trace: the event id can still be received.
	failing := EventEffect{Offset: &SettlementOffset{SettlementID: "S2", HouseholdID: "hh1", SeasonCode: "V1", IssuedOn: day(2026, 4, 2), Offset: Offset{PrincipalVND: 1}}}
	_, err = store.ReceiveEvent(ctx, a, 12, topicSettlementIssued, failing, func(Repayment) error { return boom })
	if err != nil {
		t.Fatal("an offset of nothing owed must write nothing, not fail:", err)
	}

	// Reminders are remembered per key and cooperative.
	must(store.MarkReminderSent(ctx, a, "k"))
	must(store.MarkReminderSent(ctx, a, "k"))
	if sent, _ := store.ReminderSent(ctx, a, "k"); !sent {
		t.Error("reminder not remembered")
	}
	if sent, _ := store.ReminderSent(ctx, b, "k"); sent {
		t.Error("reminder leaked to another cooperative")
	}
}
