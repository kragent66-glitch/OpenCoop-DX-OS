// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"net/http/httptest"
	"strings"
	"sync"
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
		ok, err := store.ReceiveEvent(ctx, a, id, topicSettlementIssued, offset, func(r Repayment, _ Offset) error {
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
	shortfallsBefore, _ := store.ListShortfalls(ctx, a)
	// Asking for money nothing owes is a shortfall to audit; a failing audit rolls the event back, shortfall and all.
	_, err = store.ReceiveEvent(ctx, a, 12, topicSettlementIssued, failing, func(Repayment, Offset) error { return boom })
	if !errors.Is(err, boom) {
		t.Fatalf("err = %v", err)
	}
	if seen, _ := store.Received(ctx, a, 12); seen {
		t.Error("a rolled-back event was marked received")
	}
	if fs, _ := store.ListShortfalls(ctx, a); len(fs) != len(shortfallsBefore) {
		t.Errorf("a rolled-back shortfall remained: %+v", fs)
	}

	// Reminders are remembered per key and cooperative.
	if claimed, err := store.ClaimReminder(ctx, a, "k"); err != nil || !claimed {
		t.Fatalf("claim: %v %v", claimed, err)
	}
	if claimed, _ := store.ClaimReminder(ctx, a, "k"); claimed {
		t.Error("claimed twice")
	}
	if claimed, _ := store.ClaimReminder(ctx, b, "k"); !claimed {
		t.Error("a claim of another cooperative blocked this one")
	}
}

// Review of Task 7: offsets of a household without a contract, clamping against later repayments, the as_of day, the replay guard
// and the shortfall, on the real SQL.
func TestPGOffsetsWithoutContractLaterRepaymentsReplayAndShortfall(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	suffix := time.Now().Format("150405.000")
	a, b := "RA"+suffix[:6]+suffix[7:], "RB"+suffix[:6]+suffix[7:]
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, htx := range []string{a, b} {
		must(store.SavePool(ctx, htx, Pool{EquityVND: 100_000_000_000, MaxMemberBP: 500, MaxOverdueBP: 500, UpdatedByName: "n"}))
	}
	// 1. hh2 has an advance and no contract: the offset is written for the household and pays the advance.
	_, err := store.ReceiveEvent(ctx, a, 1, topicLightingAdvanced, EventEffect{Advance: &Advance{LightingID: "L1", HouseholdID: "hh2", AmountVND: 400_000, AdvancedOn: day(2026, 3, 1)}}, nil)
	must(err)
	var audited []Repayment
	record := func(r Repayment, _ Offset) error { audited = append(audited, r); return nil }
	offsetFor := func(id, household string, o Offset, asOf time.Time) EventEffect {
		return EventEffect{Offset: &SettlementOffset{SettlementID: id, HouseholdID: household, SeasonCode: "V1", IssuedOn: asOf, Offset: o}}
	}
	_, err = store.ReceiveEvent(ctx, a, 2, topicSettlementIssued, offsetFor("S1", "hh2", Offset{AdvancesVND: 400_000}, day(2026, 4, 1)), record)
	must(err)
	if bal, _ := store.AdvanceBalances(ctx, a); bal["hh2"] != 0 {
		t.Fatalf("the advance is still owed: %+v", bal)
	}
	if bal, _ := store.AdvanceBalances(ctx, b); len(bal) != 0 {
		t.Errorf("another cooperative: %+v", bal)
	}
	rows, _ := store.ListRepayments(ctx, a, 10)
	if len(rows) != 1 || rows[0].ContractID != "" || rows[0].HouseholdID != "hh2" || rows[0].AdvancesVND != 400_000 || len(audited) != 1 {
		t.Fatalf("repayments = %+v, audited %d", rows, len(audited))
	}
	// A row that names neither or both owners, or a contract-less principal, is refused by the database.
	if _, err := store.pool.Exec(ctx, `INSERT INTO repayments (htx_code, amount_vnd, paid_on, recorded_by_name, kind, principal_vnd) VALUES ($1, 5, '2026-04-01', 'n', 'SETTLEMENT_OFFSET', 5)`, a); err == nil {
		t.Error("a repayment of nobody was saved")
	}

	// 2 and 5. A contract with 10 M disbursed on 1 January; 6 M repaid by hand on 1 May, after the as_of day 1 April.
	contract, err := store.CreateContract(ctx, a, Contract{HouseholdID: "hh1", HouseholdName: "Hộ Ba", SeasonCode: "V1", LimitVND: 1_000_000_000, InterestBP: 1200, DueOn: day(2027, 3, 31), CreatedByName: "n"})
	must(err)
	purchase, _ := store.CreatePurchase(ctx, a, Purchase{ItemName: "Phân", Unit: "bao", CreatedByName: "n"})
	must(store.AddQuote(ctx, a, Quote{PurchaseID: purchase, SupplierName: "B", UnitPriceVND: 1_000_000, CreatedByName: "n"}))
	_, quotes, _, _ := store.GetPurchase(ctx, a, purchase)
	store.AwardPurchase(ctx, a, purchase, quotes[0].ID)
	d, err := store.CreateDelivery(ctx, a, Delivery{PurchaseID: purchase, ContractID: contract, Quantity: 10, UnitPriceVND: 1_000_000, AmountVND: 10_000_000, CreatedByName: "n"}, func(Pool, []Contract) error { return nil })
	must(err)
	must(store.ConfirmDelivery(ctx, a, d, "x", time.Date(2026, 1, 1, 3, 0, 0, 0, time.UTC), func(Pool, []Contract, Delivery) error { return nil }, func(Delivery) error { return nil }))
	must(store.AddRepayment(ctx, a, Repayment{ContractID: contract, AmountVND: 6_000_000, PaidOn: day(2026, 5, 1), RecordedByName: "n"}, func([]Contract) error { return nil }, func(Repayment) error { return nil }))
	audited = nil
	asOf := day(2026, 4, 1)
	interest := simpleInterest(10_000_000, 1200, 90)
	ask := Offset{PrincipalVND: 10_000_000, InterestVND: interest}
	_, err = store.ReceiveEvent(ctx, a, 3, topicSettlementIssued, offsetFor("S2", "hh1", ask, asOf), record)
	must(err)
	rows, _ = store.ListRepayments(ctx, a, 10)
	var offset Repayment
	for _, r := range rows {
		if r.SourceRef == "settlement:S2:issued" {
			offset = r
		}
	}
	if offset.PrincipalVND != 4_000_000 || offset.InterestVND != interest || !offset.PaidOn.Equal(asOf) || offset.ContractID != contract {
		t.Fatalf("offset = %+v (principal clamped to 4 M by the later repayment, dated the as_of day)", offset)
	}
	if len(audited) != 1 {
		t.Fatalf("audited %d", len(audited))
	}
	// The shortfall is kept once, with what was asked and what was applied.
	fs, _ := store.ListShortfalls(ctx, a)
	if len(fs) != 1 || fs[0].AskedVND != 10_000_000+interest || fs[0].AppliedVND != 4_000_000+interest || fs[0].HouseholdName != "Hộ Ba" {
		t.Fatalf("shortfalls = %+v", fs)
	}
	if other, _ := store.ListShortfalls(ctx, b); len(other) != 0 {
		t.Errorf("another cooperative sees %+v", other)
	}
	// 5. The same settlement under a new event id changes nothing: no repayment, no shortfall, no audit.
	for id := int64(4); id <= 5; id++ {
		_, err = store.ReceiveEvent(ctx, a, id, topicSettlementIssued, offsetFor("S2", "hh1", ask, asOf), record)
		must(err)
	}
	rows2, _ := store.ListRepayments(ctx, a, 10)
	if len(rows2) != len(rows) || len(audited) != 1 {
		t.Errorf("replay: %d repayments (was %d), %d audits", len(rows2), len(rows), len(audited))
	}
	if fs, _ = store.ListShortfalls(ctx, a); len(fs) != 1 {
		t.Errorf("replay added a shortfall: %+v", fs)
	}
	// The contract is fully paid by now, so a further offset is a pure shortfall: it writes no repayment even under a new event id.
	small := offsetFor("S3", "hh1", Offset{PrincipalVND: 1_000_000}, day(2026, 6, 1))
	_, err = store.ReceiveEvent(ctx, a, 6, topicSettlementIssued, small, record)
	must(err)
	_, err = store.ReceiveEvent(ctx, a, 7, topicSettlementIssued, small, record)
	must(err)
	count := 0
	rows, _ = store.ListRepayments(ctx, a, 20)
	for _, r := range rows {
		if r.SourceRef == "settlement:S3:issued" {
			count++
		}
	}
	if count != 0 {
		t.Errorf("an offset of a paid contract wrote %d repayments", count)
	}
	if ok, _ := store.ResolveShortfall(ctx, b, fs[0].ID, "x"); ok {
		t.Error("another cooperative resolved a shortfall")
	}
	if ok, _ := store.ResolveShortfall(ctx, a, fs[0].ID, "Kế toán"); !ok {
		t.Error("resolve")
	}
	if ok, _ := store.ResolveShortfall(ctx, a, fs[0].ID, "Kế toán"); ok {
		t.Error("resolved twice")
	}
}

// pgLoanWorld is a cooperative with a pool and a contract of 10 M disbursed on 1 January 2026 at 12 %, for household hh1.
func pgLoanWorld(t *testing.T, store *PgStore, prefix string, member string) (string, string) {
	t.Helper()
	ctx := context.Background()
	suffix := time.Now().Format("150405.000")
	htx := prefix + suffix[:6] + suffix[7:]
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(store.SavePool(ctx, htx, Pool{EquityVND: 100_000_000_000, MaxMemberBP: 500, MaxOverdueBP: 500, UpdatedByName: "n"}))
	contract, err := store.CreateContract(ctx, htx, Contract{HouseholdID: "hh1", HouseholdName: "Hộ Ba", SeasonCode: "V1", LimitVND: 1_000_000_000, InterestBP: 1200,
		DueOn: day(2027, 3, 31), CreatedByName: "n", MemberUserID: member})
	must(err)
	purchase, _ := store.CreatePurchase(ctx, htx, Purchase{ItemName: "Phân", Unit: "bao", CreatedByName: "n"})
	must(store.AddQuote(ctx, htx, Quote{PurchaseID: purchase, SupplierName: "B", UnitPriceVND: 1_000_000, CreatedByName: "n"}))
	_, quotes, _, _ := store.GetPurchase(ctx, htx, purchase)
	store.AwardPurchase(ctx, htx, purchase, quotes[0].ID)
	d, err := store.CreateDelivery(ctx, htx, Delivery{PurchaseID: purchase, ContractID: contract, Quantity: 10, UnitPriceVND: 1_000_000, AmountVND: 10_000_000, CreatedByName: "n"}, func(Pool, []Contract) error { return nil })
	must(err)
	must(store.ConfirmDelivery(ctx, htx, d, "x", time.Date(2026, 1, 1, 3, 0, 0, 0, time.UTC), func(Pool, []Contract, Delivery) error { return nil }, func(Delivery) error { return nil }))
	return htx, contract
}

// A settlement is offset once whatever event id carries it: a partial offset that applied money, and a settlement that was only a
// shortfall (nothing owed then), which a later advance must never turn into a payment.
func TestPGReplayOfAnOffsetNeverAppliesItTwice(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	htx, contract := pgLoanWorld(t, store, "RP", "")
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	record := func(Repayment, Offset) error { return nil }
	offsetFor := func(id, household string, o Offset) EventEffect {
		return EventEffect{Offset: &SettlementOffset{SettlementID: id, HouseholdID: household, SeasonCode: "V1", IssuedOn: day(2026, 4, 1), Offset: o}}
	}
	count := func(ref string) (n int) {
		rows, _ := store.ListRepayments(ctx, htx, 50)
		for _, r := range rows {
			if r.SourceRef == ref {
				n++
			}
		}
		return n
	}
	// Partial: asks 2 M of the 10 M owed, applied in full, replayed under two new event ids.
	for id := int64(1); id <= 3; id++ {
		_, err := store.ReceiveEvent(ctx, htx, id, topicSettlementIssued, offsetFor("S1", "hh1", Offset{PrincipalVND: 2_000_000}), record)
		must(err)
	}
	if n := count("settlement:S1:issued"); n != 1 {
		t.Fatalf("a partial offset replayed under new event ids wrote %d repayments, want 1", n)
	}
	_, book, _ := store.LoanBook(ctx, htx, "hh1", "V1")
	if p := computeBalance(book, day(2026, 4, 1)).PrincipalVND; p != 8_000_000 {
		t.Errorf("principal = %d, want 8 M", p)
	}
	// Pure shortfall: hh2 owes nothing, so S9 leaves a shortfall row and no repayment ...
	_, err := store.ReceiveEvent(ctx, htx, 10, topicSettlementIssued, offsetFor("S9", "hh2", Offset{AdvancesVND: 400_000}), record)
	must(err)
	if fs, _ := store.ListShortfalls(ctx, htx); len(fs) != 1 || count("settlement:S9:issued") != 0 {
		t.Fatalf("shortfalls %+v", fs)
	}
	// ... and a new advance followed by the same settlement under a new event id applies nothing.
	_, err = store.ReceiveEvent(ctx, htx, 11, topicLightingAdvanced, EventEffect{Advance: &Advance{LightingID: "L2", HouseholdID: "hh2", AmountVND: 300_000, AdvancedOn: day(2026, 5, 1)}}, nil)
	must(err)
	_, err = store.ReceiveEvent(ctx, htx, 12, topicSettlementIssued, offsetFor("S9", "hh2", Offset{AdvancesVND: 400_000}), record)
	must(err)
	if bal, _ := store.AdvanceBalances(ctx, htx); bal["hh2"] != 300_000 || count("settlement:S9:issued") != 0 {
		t.Errorf("the replay of a pure-shortfall settlement applied money: %+v", bal)
	}
	_ = contract
}

// lockedCore makes the fake core safe for goroutines and slow enough that two runs overlap.
type lockedCore struct {
	*fakeCore
	mu sync.Mutex
}

func (c *lockedCore) Notify(ctx context.Context, who Caller, n Notification) error {
	time.Sleep(60 * time.Millisecond)
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.fakeCore.Notify(ctx, who, n)
}

func (c *lockedCore) RecordAudit(ctx context.Context, who Caller, op, subject string, details map[string]any) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.fakeCore.RecordAudit(ctx, who, op, subject, details)
}

func TestPGTwoConcurrentRemindersSendOncePerAudience(t *testing.T) {
	store := pgStore(t)
	htx, contract := pgLoanWorld(t, store, "RM", "kc-ba")
	core := &lockedCore{fakeCore: &fakeCore{}}
	server := NewServer(store, core, Config{Secret: testSecret, Now: func() time.Time { return testNow }})
	body := `{"contract_id":"` + contract + `"}`
	call := func() int {
		req := httptest.NewRequest("POST", "/agent/actions/loan-remind", strings.NewReader(body))
		req.Header.Set("X-Dxos-App-Gateway", testSecret)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", actorToken())
		req.Header.Set("X-Dxos-Acting-Sub", "approver-1")
		req.Header.Set("X-Dxos-Acting-Role", "accountant")
		req.Header.Set("X-Dxos-Acting-Htx", htx)
		rec := httptest.NewRecorder()
		server.Handler().ServeHTTP(rec, req)
		return rec.Code
	}
	var wait sync.WaitGroup
	codes := make([]int, 4)
	for i := range codes {
		wait.Add(1)
		go func() {
			defer wait.Done()
			codes[i] = call()
		}()
	}
	wait.Wait()
	for _, code := range codes {
		if code != 200 {
			t.Fatalf("codes = %v", codes)
		}
	}
	members, officers := 0, 0
	for _, n := range core.notices {
		if len(n.n.Users) > 0 {
			members++
		}
		if len(n.n.Roles) > 0 {
			officers++
		}
	}
	if members != 1 || officers != 1 || len(core.audits) != 2 {
		t.Fatalf("%d member, %d officer notices, %d audits from 4 concurrent runs", members, officers, len(core.audits))
	}
	// A send that fails releases its claim, so the next approval sends it.
	if claimed, _ := store.ClaimReminder(ctx0, htx, "k"); !claimed {
		t.Fatal("first claim")
	}
	if claimed, _ := store.ClaimReminder(ctx0, htx, "k"); claimed {
		t.Error("claimed twice")
	}
	if err := store.ReleaseReminder(ctx0, htx, "k"); err != nil {
		t.Fatal(err)
	}
	if claimed, _ := store.ClaimReminder(ctx0, htx, "k"); !claimed {
		t.Error("a released claim cannot be taken again")
	}
}

var ctx0 = context.Background()
