// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"net/url"
	"os"
	"testing"
	"time"
)

// Runs against a throwaway PostgreSQL with schema app_coop_ledger and migrations/001_init.sql applied, only when
// LEDGER_TEST_DB_URL is set.
func pgStore(t *testing.T) *PgStore {
	t.Helper()
	raw := os.Getenv("LEDGER_TEST_DB_URL")
	if raw == "" {
		t.Skip("LEDGER_TEST_DB_URL is not set")
	}
	parsed, err := url.Parse(raw)
	if err != nil || (parsed.Hostname() != "127.0.0.1" && parsed.Hostname() != "localhost") {
		t.Fatal("LEDGER_TEST_DB_URL must point at 127.0.0.1 or localhost: this test writes rows")
	}
	store, err := NewPgStore(context.Background(), raw, dbSchema)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(store.Close)
	return store
}

func TestPGLedgerSettlementsAndDistribution(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	suffix := time.Now().Format("150405.000")
	a, b := "LA"+suffix[:6]+suffix[7:], "LB"+suffix[:6]+suffix[7:]
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	on := day(2026, 6, 15)
	check(store.AddPosting(ctx, a, Posting{PostedOn: on, Scope: "INTERNAL", Kind: "SERVICE_FEE", HouseholdID: "hh1", HouseholdName: "Hộ Ba", AmountVND: 75_000_000, ServiceUsageVND: 300_000_000, SourceApp: "manual", SourceRef: "PT-1", CreatedByName: "n"}))
	check(store.AddPosting(ctx, a, Posting{PostedOn: on, Scope: "INTERNAL", Kind: "SERVICE_FEE", HouseholdID: "hh2", HouseholdName: "Hộ Năm", AmountVND: 25_000_000, ServiceUsageVND: 100_000_000, SourceApp: "manual", CreatedByName: "n"}))
	check(store.AddPosting(ctx, a, Posting{PostedOn: on, Scope: "EXTERNAL", Kind: "SALE", AmountVND: 50_000_000, SourceApp: "manual", CreatedByName: "n"}))
	check(store.AddPosting(ctx, a, Posting{PostedOn: day(2025, 6, 1), Scope: "EXTERNAL", Kind: "OTHER_COST", AmountVND: -1, SourceApp: "manual", CreatedByName: "n"}))
	if err := store.AddPosting(ctx, a, Posting{PostedOn: on, Scope: "INTERNAL", Kind: "SALE", HouseholdID: "hh1", AmountVND: 1, SourceApp: "manual", SourceRef: "PT-1", CreatedByName: "n"}); !errors.Is(err, errDuplicate) {
		t.Errorf("duplicate voucher: %v", err)
	}
	if err := store.AddPosting(ctx, a, Posting{PostedOn: on, Scope: "EXTERNAL", Kind: "SALE", AmountVND: 1, ServiceUsageVND: 5, SourceApp: "manual", CreatedByName: "n"}); err == nil {
		t.Error("usage on an external posting passed the CHECK")
	}
	in, ex, err := store.YearResults(ctx, a, 2026)
	if err != nil || in != 100_000_000 || ex != 50_000_000 {
		t.Fatalf("results = %d %d %v", in, ex, err)
	}
	usage, err := store.YearUsage(ctx, a, 2026)
	if err != nil || len(usage) != 2 || usage[0].UsageVND != 300_000_000 {
		t.Fatalf("usage = %+v %v", usage, err)
	}
	if list, _ := store.ListPostings(ctx, a, 2026, 10); len(list) != 3 {
		t.Errorf("postings 2026 = %d", len(list))
	}
	if list, _ := store.ListPostings(ctx, b, 2026, 10); len(list) != 0 {
		t.Error("another cooperative sees the postings")
	}

	st := Settlement{HouseholdID: "hh1", HouseholdName: "Hộ Ba", SeasonCode: "V1", SalesVND: 100, PrincipalVND: 30, InterestVND: 5, ServiceFeeVND: 5, CreatedByName: "n"}
	st.NetVND = 61 // wrong on purpose
	if _, err := store.CreateSettlement(ctx, a, st); err == nil {
		t.Error("a wrong net passed the CHECK")
	}
	st.NetVND = SettlementNet(100, 30, 5, 5)
	sid, err := store.CreateSettlement(ctx, a, st)
	check(err)
	if _, err := store.CreateSettlement(ctx, a, st); !errors.Is(err, errDuplicate) {
		t.Errorf("duplicate settlement: %v", err)
	}
	if ok, _ := store.PaySettlement(ctx, a, sid, on); ok {
		t.Error("paid before issued")
	}
	if ok, _ := store.IssueSettlement(ctx, b, sid, on, noAudit); ok {
		t.Error("another cooperative issued it")
	}
	auditDown := func() error { return errors.New("audit down") }
	if ok, err := store.IssueSettlement(ctx, a, sid, day(2026, 11, 30), auditDown); ok || err == nil {
		t.Errorf("issued although the audit failed: %v %v", ok, err)
	}
	if list, _ := store.ListSettlements(ctx, a, 5); list[0].Status != "DRAFT" || list[0].DueOn != nil {
		t.Errorf("the failed issue was kept: %+v", list[0])
	}
	if ok, _ := store.IssueSettlement(ctx, a, sid, day(2026, 11, 30), noAudit); !ok {
		t.Fatal("issue")
	}
	list, _ := store.ListSettlements(ctx, a, 5)
	if list[0].DueOn == nil || !list[0].DueOn.Equal(day(2026, 12, 7)) {
		t.Errorf("due = %v", list[0].DueOn)
	}
	if ok, _ := store.VoidSettlement(ctx, a, sid); ok {
		t.Error("an issued settlement was voided")
	}
	if ok, _ := store.PaySettlement(ctx, a, sid, day(2026, 12, 3)); !ok {
		t.Error("pay")
	}
	owed := Settlement{HouseholdID: "hh2", HouseholdName: "Hộ Hai", SeasonCode: "V1", SalesVND: 10, PrincipalVND: 40, CreatedByName: "n"}
	owed.NetVND = SettlementNet(10, 40, 0, 0)
	oid, err := store.CreateSettlement(ctx, a, owed)
	check(err)
	if ok, _ := store.IssueSettlement(ctx, a, oid, on, noAudit); !ok {
		t.Fatal("issue the owed settlement")
	}
	if ok, _ := store.PaySettlement(ctx, a, oid, on); ok {
		t.Error("a negative settlement was marked paid")
	}

	check(store.AddSupervisor(ctx, a, Supervisor{UserID: "u5", HouseholdName: "Hộ Kiểm Soát", NamedByName: "n"}))
	check(store.AddSupervisor(ctx, a, Supervisor{UserID: "u5", HouseholdName: "Hộ Kiểm Soát", NamedByName: "n"})) // twice is once
	if sv, _ := store.ListSupervisors(ctx, a); len(sv) != 1 {
		t.Errorf("supervisors = %+v", sv)
	}
	d := Distribution{FiscalYear: 2026, InternalResultVND: in, ExternalResultVND: ex, FundBP: 2000, DistributableVND: Distributable(in, 2000), TotalUsageVND: 400_000_000, PreparedBySub: "u4", PreparedByName: "Kế toán"}
	id, err := store.CreateDistribution(ctx, a, d, Distribute(d.DistributableVND, usage))
	check(err)
	if _, err := store.CreateDistribution(ctx, a, d, nil); !errors.Is(err, errDuplicate) {
		t.Errorf("second distribution of a year: %v", err)
	}
	if ok, _ := store.CheckDistribution(ctx, a, id, "u4", "Kế toán", time.Now()); ok {
		t.Error("the preparer checked their own distribution")
	}
	if ok, _ := store.ApproveDistribution(ctx, a, id, "BB-1", on, noAudit); ok {
		t.Error("approved before the check")
	}
	if ok, _ := store.CheckDistribution(ctx, a, id, "u5", "Kiểm soát", time.Now()); !ok {
		t.Fatal("check")
	}
	if ok, _ := store.DiscardDistribution(ctx, a, id); ok {
		t.Error("a checked distribution was discarded")
	}
	if ok, err := store.ApproveDistribution(ctx, a, id, "BB-1", day(2026, 11, 30), func() error { return errors.New("audit down") }); ok || err == nil {
		t.Errorf("approved although the audit failed: %v %v", ok, err)
	}
	if got, _, _, _ := store.GetDistribution(ctx, a, id); got.Status != "CHECKED" || got.AssemblyRef != "" {
		t.Errorf("the failed approval was kept: %+v", got)
	}
	if ok, _ := store.ApproveDistribution(ctx, a, id, "BB-1", day(2026, 11, 30), noAudit); !ok {
		t.Fatal("approve")
	}
	got, lines, ok, err := store.GetDistribution(ctx, a, id)
	if err != nil || !ok || got.Status != "APPROVED" || len(lines) != 2 || lines[0].AmountVND != 60_000_000 || lines[1].AmountVND != 20_000_000 {
		t.Fatalf("distribution = %+v %+v %v", got, lines, err)
	}
	slips, err := store.ApprovedLines(ctx, a, []string{"hh1"})
	if err != nil || len(slips) != 1 || slips[0].FiscalYear != 2026 || slips[0].AmountVND != 60_000_000 {
		t.Errorf("slips = %+v %v", slips, err)
	}
	if slips, _ := store.ApprovedLines(ctx, b, []string{"hh1"}); len(slips) != 0 {
		t.Error("another cooperative reads the slips")
	}
}

func noAudit() error { return nil }
