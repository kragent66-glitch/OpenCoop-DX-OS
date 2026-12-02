// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"net/url"
	"os"
	"strconv"
	"sync"
	"testing"
	"time"
)

// Runs against a throwaway PostgreSQL with schema app_coop_finance and migrations/001_init.sql, 002_hold.sql and 003_events_advances.sql applied, only when
// FINANCE_TEST_DB_URL is set:
//
//	FINANCE_TEST_DB_URL=postgresql://user:password@127.0.0.1:5432/db go test -run PG ./...
func pgStore(t *testing.T) *PgStore {
	t.Helper()
	raw := os.Getenv("FINANCE_TEST_DB_URL")
	if raw == "" {
		t.Skip("FINANCE_TEST_DB_URL is not set")
	}
	parsed, err := url.Parse(raw)
	if err != nil || (parsed.Hostname() != "127.0.0.1" && parsed.Hostname() != "localhost") {
		t.Fatal("FINANCE_TEST_DB_URL must point at 127.0.0.1 or localhost: this test writes rows")
	}
	store, err := NewPgStore(context.Background(), raw, dbSchema)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(store.Close)
	return store
}

func TestPGLendingAndItsGates(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	suffix := time.Now().Format("150405.000")
	a, b := "FA"+suffix[:6]+suffix[7:], "FB"+suffix[:6]+suffix[7:]
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	today := day(2026, 11, 30)
	if _, err := store.CreateDelivery(ctx, a, Delivery{}, func(Pool, []Contract) error { return nil }); !errors.Is(err, errNoPool) {
		t.Fatalf("no pool: %v", err)
	}
	if err := store.SavePool(ctx, a, Pool{EquityVND: 1_000_000_000, MaxMemberBP: 600, MaxOverdueBP: 500, UpdatedByName: "n"}); err == nil {
		t.Error("the CHECK let a 6 % cap in")
	}
	check(store.SavePool(ctx, a, Pool{EquityVND: 1_000_000_000, MaxMemberBP: 500, MaxOverdueBP: 500, UpdatedByName: "n"}))
	check(store.SavePool(ctx, b, Pool{EquityVND: 1, MaxMemberBP: 500, MaxOverdueBP: 500, UpdatedByName: "n"}))
	if p, ok, _ := store.GetPool(ctx, a); !ok || MemberCap(p) != 50_000_000 {
		t.Fatalf("pool = %+v", p)
	}
	c1, err := store.CreateContract(ctx, a, Contract{HouseholdID: "hh1", HouseholdName: "Hộ Ba", SeasonCode: "V1", LimitVND: 50_000_000, InterestBP: 600, DueOn: day(2027, 3, 31), CreatedByName: "n"})
	check(err)
	if _, err := store.CreateContract(ctx, a, Contract{HouseholdID: "hh1", HouseholdName: "Hộ Ba", SeasonCode: "V1", LimitVND: 1, DueOn: day(2027, 3, 31), CreatedByName: "n"}); !errors.Is(err, errDuplicateContract) {
		t.Errorf("duplicate: %v", err)
	}
	purchase, err := store.CreatePurchase(ctx, a, Purchase{ItemName: "Thức ăn", Unit: "bao", CreatedByName: "n"})
	check(err)
	check(store.AddQuote(ctx, a, Quote{PurchaseID: purchase, SupplierName: "Đại lý B", UnitPriceVND: 500_000, CreatedByName: "n"}))
	_, quotes, _, err := store.GetPurchase(ctx, a, purchase)
	check(err)
	if ok, _ := store.AwardPurchase(ctx, a, purchase, quotes[0].ID); !ok {
		t.Fatal("award")
	}
	if _, _, ok, _ := store.GetPurchase(ctx, b, purchase); ok {
		t.Error("another cooperative reads the purchase")
	}

	// Ten deliveries of 10 M each at the same moment against a 50 M cap: the pool lock lets exactly five through.
	var wait sync.WaitGroup
	var mu sync.Mutex
	saved := 0
	for i := 0; i < 10; i++ {
		wait.Add(1)
		go func() {
			defer wait.Done()
			_, err := store.CreateDelivery(ctx, a, Delivery{PurchaseID: purchase, ContractID: c1, Quantity: 20, UnitPriceVND: 500_000, AmountVND: 10_000_000, CreatedByName: "n" + strconv.Itoa(i)},
				func(p Pool, cs []Contract) error { return checkNewDelivery(p, cs, c1, 10_000_000, today) })
			var gate *GateError
			if err != nil && !errors.As(err, &gate) {
				t.Error(err)
			}
			if err == nil {
				mu.Lock()
				saved++
				mu.Unlock()
			}
		}()
	}
	wait.Wait()
	if saved != 5 {
		t.Fatalf("%d racing deliveries were saved against a 50 M cap, want 5", saved)
	}
	contracts, err := store.ListContracts(ctx, a)
	check(err)
	if len(contracts) != 1 || contracts[0].PendingVND != 50_000_000 || contracts[0].ConfirmedVND != 0 || contracts[0].Outstanding() != 0 {
		t.Fatalf("balances = %+v", contracts)
	}
	list, err := store.ListDeliveries(ctx, a, 20)
	check(err)
	if len(list) != 5 || list[0].HouseholdID != "hh1" || list[0].ItemName != "Thức ăn" {
		t.Fatalf("deliveries = %+v", list)
	}

	// Confirming: the record callback decides; a failing audit leaves the delivery pending.
	boom := errors.New("audit down")
	err = store.ConfirmDelivery(ctx, a, list[0].ID, "Hộ Ba", time.Now(), func(Pool, []Contract, Delivery) error { return nil }, func(Delivery) error { return boom })
	if !errors.Is(err, boom) {
		t.Fatalf("err = %v", err)
	}
	check(store.ConfirmDelivery(ctx, a, list[0].ID, "Hộ Ba", time.Now(), func(Pool, []Contract, Delivery) error { return nil }, func(Delivery) error { return nil }))
	if err := store.ConfirmDelivery(ctx, a, list[0].ID, "x", time.Now(), func(Pool, []Contract, Delivery) error { return nil }, func(Delivery) error { return nil }); !errors.Is(err, errNotPending) {
		t.Errorf("confirmed twice: %v", err)
	}
	if err := store.ConfirmDelivery(ctx, b, list[1].ID, "x", time.Now(), func(Pool, []Contract, Delivery) error { return nil }, func(Delivery) error { return nil }); !errors.Is(err, errNotPending) {
		t.Errorf("another cooperative confirmed: %v", err)
	}
	if ok, _ := store.VoidDelivery(ctx, a, list[0].ID); ok {
		t.Error("a confirmed delivery was voided")
	}
	if ok, _ := store.VoidDelivery(ctx, a, list[1].ID); !ok {
		t.Error("void a pending delivery")
	}
	contracts, _ = store.ListContracts(ctx, a)
	if contracts[0].ConfirmedVND != 10_000_000 || contracts[0].PendingVND != 30_000_000 {
		t.Errorf("balances = %+v", contracts[0])
	}
	check(store.AddRepayment(ctx, a, Repayment{ContractID: c1, AmountVND: 4_000_000, PaidOn: today, RecordedByName: "n"},
		func(cs []Contract) error { return checkRepayment(cs, c1, 4_000_000) }, func(Repayment) error { return nil }))
	err = store.AddRepayment(ctx, a, Repayment{ContractID: c1, AmountVND: 6_000_001, PaidOn: today, RecordedByName: "n"},
		func(cs []Contract) error { return checkRepayment(cs, c1, 6_000_001) }, func(Repayment) error { return nil })
	var gate *GateError
	if !errors.As(err, &gate) {
		t.Errorf("over-repayment: %v", err)
	}
	contracts, _ = store.ListContracts(ctx, a)
	if contracts[0].Outstanding() != 6_000_000 {
		t.Errorf("outstanding = %d", contracts[0].Outstanding())
	}
	if r, _ := store.ListRepayments(ctx, a, 5); len(r) != 1 || r[0].HouseholdName != "Hộ Ba" {
		t.Errorf("repayments = %+v", r)
	}
	// The foreign keys carry htx_code: another cooperative cannot repay this contract.
	if err := store.AddRepayment(ctx, b, Repayment{ContractID: c1, AmountVND: 1, PaidOn: today, RecordedByName: "n"},
		func([]Contract) error { return nil }, func(Repayment) error { return nil }); err == nil {
		t.Error("a repayment of another cooperative's contract was saved")
	}
}

func TestPGHoldAndReleaseAContract(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	htx := "FH" + time.Now().Format("150405")
	if err := store.SavePool(ctx, htx, Pool{EquityVND: 1_000_000_000, MaxMemberBP: 500, MaxOverdueBP: 500, UpdatedByName: "n"}); err != nil {
		t.Fatal(err)
	}
	id, err := store.CreateContract(ctx, htx, Contract{HouseholdID: "hh1", HouseholdName: "Hộ Ba", SeasonCode: "V1", LimitVND: 1_000_000, DueOn: day(2027, 3, 31), CreatedByName: "n"})
	if err != nil {
		t.Fatal(err)
	}
	allow, saved := func(Contract) error { return nil }, 0
	record := func(Contract) error { saved++; return nil }
	at := time.Now()
	if err := store.HoldContract(ctx, htx, id, "approver", at, allow, record); err != nil {
		t.Fatal(err)
	}
	if err := store.HoldContract(ctx, htx, id, "other", at, allow, record); err != nil || saved != 1 {
		t.Fatalf("second hold: %v, recorded %d times", err, saved)
	}
	if cs, _ := store.ListContracts(ctx, htx); cs[0].HeldAt == nil || cs[0].HeldBy != "approver" {
		t.Fatalf("contract = %+v", cs[0])
	}
	if err := store.HoldContract(ctx, "FHX"+htx, id, "x", at, allow, record); !errors.Is(err, errNoPool) {
		t.Errorf("another cooperative: %v", err)
	}
	if err := store.ReleaseContract(ctx, htx, id, record); err != nil {
		t.Fatal(err)
	}
	if err := store.ReleaseContract(ctx, htx, id, record); !errors.Is(err, errNotHeld) {
		t.Errorf("release twice: %v", err)
	}
	if cs, _ := store.ListContracts(ctx, htx); cs[0].HeldAt != nil || cs[0].HeldBy != "" {
		t.Fatalf("contract = %+v", cs[0])
	}
}
