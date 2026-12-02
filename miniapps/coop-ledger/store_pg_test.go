// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"fmt"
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

func uniqueHtx(prefix string) string {
	suffix := time.Now().Format("150405.000")
	return prefix + suffix[:6] + suffix[7:]
}

func TestPGEventsReversalsSeasonsAndIssue(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	a, b := uniqueHtx("EA"), uniqueHtx("EB")
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	// Seasons: no overlap, per cooperative.
	check(store.AddSeason(ctx, a, Season{Code: "V1", Name: "Vụ 1", StartsOn: day(2026, 1, 1), EndsOn: day(2026, 6, 30)}))
	check(store.AddSeason(ctx, a, Season{Code: "V2", Name: "Vụ 2", StartsOn: day(2026, 7, 1), EndsOn: day(2026, 12, 31)}))
	check(store.AddSeason(ctx, b, Season{Code: "V1", Name: "Vụ 1", StartsOn: day(2026, 1, 1), EndsOn: day(2026, 12, 31)})) // another cooperative may overlap
	if err := store.AddSeason(ctx, a, Season{Code: "V3", Name: "x", StartsOn: day(2026, 6, 30), EndsOn: day(2026, 7, 2)}); !errors.Is(err, errOverlap) {
		t.Errorf("overlap: %v", err)
	}
	if err := store.AddSeason(ctx, a, Season{Code: "V1", Name: "x", StartsOn: day(2030, 1, 1), EndsOn: day(2030, 2, 1)}); !errors.Is(err, errDuplicate) {
		t.Errorf("duplicate code: %v", err)
	}
	if code, _ := store.SeasonOn(ctx, a, day(2026, 7, 1)); code != "V2" {
		t.Errorf("season on = %q", code)
	}
	if code, _ := store.SeasonOn(ctx, a, day(2027, 7, 1)); code != "" {
		t.Errorf("season outside = %q", code)
	}

	// A confirmed ticket posts once; the event repeated does nothing; a void reverses once.
	sale := Posting{PostedOn: day(2026, 3, 1), Kind: "SALE", HouseholdID: "hh1", AmountVND: 5_000_000, SourceApp: "dragon-fruit", SourceRef: "ticket:T1:confirmed", SeasonCode: "V1", CreatedByName: "t"}
	if ok, err := store.ApplyEvent(ctx, a, 1, "x", Effect{Posting: &sale}); !ok || err != nil {
		t.Fatalf("apply: %v %v", ok, err)
	}
	if ok, _ := store.ApplyEvent(ctx, a, 1, "x", Effect{Posting: &sale}); ok {
		t.Error("the same event id applied twice")
	}
	if ok, _ := store.ApplyEvent(ctx, a, 2, "x", Effect{Posting: &sale}); !ok {
		t.Error("a new event id for the same source must be recorded")
	}
	if seen, _ := store.EventReceived(ctx, b, 1); seen {
		t.Error("an event of another cooperative counts as received")
	}
	void := Void{SourceApp: "dragon-fruit", OriginalRef: "ticket:T1:confirmed", Ref: "ticket:T1:voided"}
	for id := int64(3); id <= 5; id++ { // three deliveries under three event ids
		if ok, err := store.ApplyEvent(ctx, a, id, "v", Effect{Void: &void}); !ok || err != nil {
			t.Fatal(ok, err)
		}
	}
	list, _ := store.ListPostings(ctx, a, 2026, 10)
	if len(list) != 2 {
		t.Fatalf("postings = %+v", list)
	}
	var orig, rev Posting
	for _, p := range list {
		if p.ReversesID != "" {
			rev = p
		} else {
			orig = p
		}
	}
	if rev.AmountVND != -5_000_000 || rev.ReversesID != orig.ID || rev.SeasonCode != "V1" || rev.Scope != "INTERNAL" || rev.SourceRef != "ticket:T1:voided" {
		t.Errorf("reversal = %+v of %+v", rev, orig)
	}
	other := Void{SourceApp: "dragon-fruit", OriginalRef: "ticket:NONE:confirmed", Ref: "ticket:NONE:voided"} // a void without its original
	if ok, err := store.ApplyEvent(ctx, a, 6, "v", Effect{Void: &other}); !ok || err != nil {
		t.Fatal(ok, err)
	}
	if list, _ := store.ListPostings(ctx, a, 2026, 10); len(list) != 2 {
		t.Errorf("a void without an original wrote %d postings", len(list)-2)
	}
	if _, err := store.pool.Exec(ctx, `INSERT INTO postings (htx_code, posted_on, scope, kind, household_id, amount_vnd, created_by_name, reverses_posting_id)
VALUES ($1, '2026-03-01', 'INTERNAL', 'SALE', 'hh1', -1, 'n', $2::uuid)`, a, orig.ID); err == nil {
		t.Error("a posting was reversed twice")
	}
	if _, err := store.pool.Exec(ctx, `INSERT INTO postings (htx_code, posted_on, scope, kind, household_id, amount_vnd, created_by_name) VALUES ($1, '2026-03-01', 'INTERNAL', 'GIFT', 'hh1', 1, 'n')`, a); err == nil {
		t.Error("an unknown kind passed the CHECK")
	}

	// A document without a member waits, then posts under the same source_ref; a void cancels a waiting one.
	park := Unassigned{SourceApp: "dragon-fruit", SourceRef: "ticket:T9:confirmed", Kind: "SALE", AmountVND: 1_000_000, PostedOn: day(2026, 8, 1), SeasonCode: "V2"}
	check2 := func(ok bool, err error) {
		t.Helper()
		if !ok || err != nil {
			t.Fatal(ok, err)
		}
	}
	check2(store.ApplyEvent(ctx, a, 7, "x", Effect{Park: &park}))
	check2(store.ApplyEvent(ctx, a, 8, "x", Effect{Park: &Unassigned{SourceApp: "dragon-fruit", SourceRef: "ticket:T8:confirmed", Kind: "SALE", AmountVND: 2, PostedOn: day(2026, 8, 1)}}))
	check2(store.ApplyEvent(ctx, a, 9, "v", Effect{Void: &Void{SourceApp: "dragon-fruit", OriginalRef: "ticket:T8:confirmed", Ref: "ticket:T8:voided"}}))
	waiting, _ := store.ListUnassigned(ctx, a)
	if len(waiting) != 1 || waiting[0].SourceRef != "ticket:T9:confirmed" {
		t.Fatalf("waiting = %+v", waiting)
	}
	if ok, _ := store.AssignDocument(ctx, b, waiting[0].ID, "hh2", "Hộ Hai", "kt"); ok {
		t.Error("another cooperative assigned the document")
	}
	check2(store.AssignDocument(ctx, a, waiting[0].ID, "hh2", "Hộ Hai", "kt"))
	if ok, _ := store.AssignDocument(ctx, a, waiting[0].ID, "hh2", "Hộ Hai", "kt"); ok {
		t.Error("assigned twice")
	}
	if list, _ := store.ListPostings(ctx, a, 2026, 10); len(list) != 3 {
		t.Errorf("postings after assign = %d", len(list))
	}

	// Debt kinds stay out of the results and the usage.
	in0, ex0, _ := store.YearResults(ctx, a, 2026)
	use0, _ := store.YearUsage(ctx, a, 2026)
	for i, kind := range []string{"ADVANCE", "LOAN_DISBURSEMENT", "LOAN_REPAYMENT", "SETTLEMENT_OFFSET"} {
		check(store.AddPosting(ctx, a, Posting{PostedOn: day(2026, 5, 1), Scope: "INTERNAL", Kind: kind, HouseholdID: "hh1", AmountVND: -999_000, SourceApp: "x", SourceRef: fmt.Sprint("k", i), CreatedByName: "t"}))
	}
	in1, ex1, _ := store.YearResults(ctx, a, 2026)
	use1, _ := store.YearUsage(ctx, a, 2026)
	if in0 != in1 || ex0 != ex1 || fmt.Sprint(use0) != fmt.Sprint(use1) {
		t.Errorf("results moved: %d %d -> %d %d", in0, ex0, in1, ex1)
	}

	// Candidates need an ended season; the settlement is issued once, with its offsets and event, and rolls back with the audit.
	check(store.AddPosting(ctx, a, Posting{PostedOn: day(2026, 4, 1), Scope: "INTERNAL", Kind: "SERVICE_FEE", HouseholdID: "hh1", HouseholdName: "Hộ Ba", SeasonCode: "V1", AmountVND: 100, SourceApp: "manual", CreatedByName: "t"}))
	pairs, err := store.SeasonCandidates(ctx, a, day(2026, 9, 1), 10)
	if err != nil || len(pairs) != 1 || pairs[0].HouseholdID != "hh1" || pairs[0].SeasonCode != "V1" {
		t.Fatalf("candidates = %+v %v", pairs, err)
	}
	if pairs, _ := store.SeasonCandidates(ctx, a, day(2026, 5, 1), 10); len(pairs) != 0 {
		t.Errorf("a season that has not ended is a candidate: %+v", pairs)
	}
	sp, _ := store.SeasonPostings(ctx, a, "hh1", "V1")
	if len(sp) != 7 { // sale, reversal, fee and the four debt postings with no season whose day falls in V1
		t.Errorf("season postings = %d: %+v", len(sp), sp)
	}
	st := Settlement{HouseholdID: "hh1", HouseholdName: "Hộ Ba", SeasonCode: "V1", SalesVND: 0, PrincipalVND: 40, AdvancesVND: 10, InterestVND: 5, ServiceFeeVND: 100, CreatedByName: "ai"}
	asOf := day(2026, 11, 30)
	st.NetVND, st.BasisAsOf = SettlementNet(st.SalesVND, st.PrincipalVND, st.InterestVND, st.ServiceFeeVND), &asOf
	idsNow := func() []string {
		now, _ := store.SeasonPostings(ctx, a, "hh1", "V1")
		out := make([]string, len(now))
		for i, p := range now {
			out[i] = p.ID
		}
		return out
	}
	build := func(id string) IssueExtras { return issueExtras(id, st, day(2026, 11, 30)) }
	record := func(fail bool) func(string) error {
		return func(string) error {
			if fail {
				return errors.New("audit down")
			}
			return nil
		}
	}
	if _, created, err := store.CreateIssuedSettlement(ctx, a, st, day(2026, 11, 30), idsNow(), build, record(true)); created || err == nil {
		t.Errorf("issued although the audit failed: %v %v", created, err)
	}
	if _, found, _ := store.FindSettlement(ctx, a, "hh1", "V1"); found {
		t.Error("the failed issue was kept")
	}
	if all, _ := store.ListPostings(ctx, a, 2026, 100); len(all) != 0 && func() bool {
		for _, p := range all {
			if p.Kind == "SETTLEMENT_OFFSET" && p.SourceApp == "coop-ledger" {
				return true
			}
		}
		return false
	}() {
		t.Error("offsets of a failed issue were kept")
	}
	// A posting that arrived after the approver looked: the issue refuses and writes nothing.
	staleIDs := idsNow()
	check(store.AddPosting(ctx, a, Posting{PostedOn: day(2026, 5, 2), Scope: "INTERNAL", Kind: "LOAN_REPAYMENT", HouseholdID: "hh1", AmountVND: 10, SourceApp: "coop-finance", SourceRef: "repayment:late", CreatedByName: "t"}))
	if _, created, err := store.CreateIssuedSettlement(ctx, a, st, day(2026, 11, 30), staleIDs, build, record(false)); created || !errors.Is(err, errBasisChanged) {
		t.Errorf("issued on a stale basis: %v %v", created, err)
	}
	if _, found, _ := store.FindSettlement(ctx, a, "hh1", "V1"); found {
		t.Error("a stale issue was kept")
	}
	issued, created, err := store.CreateIssuedSettlement(ctx, a, st, day(2026, 11, 30), idsNow(), build, record(false))
	if err != nil || !created || issued.Status != "ISSUED" || !issued.DueOn.Equal(day(2026, 12, 7)) {
		t.Fatalf("issue = %+v %v %v", issued, created, err)
	}
	if _, created, err := store.CreateIssuedSettlement(ctx, a, st, day(2026, 11, 30), idsNow(), build, record(false)); created || err != nil {
		t.Errorf("second issue: %v %v", created, err)
	}
	got, found, _ := store.FindSettlementByID(ctx, a, issued.ID)
	if !found || got.AdvancesVND != 10 || got.Status != "ISSUED" || got.ChangedAfter || got.BasisAsOf == nil || !got.BasisAsOf.Equal(asOf) {
		t.Errorf("settlement = %+v", got)
	}
	if _, found, _ := store.FindSettlementByID(ctx, b, issued.ID); found {
		t.Error("another cooperative reads the settlement")
	}
	offsets := 0
	all, _ := store.ListPostings(ctx, a, 2026, 100)
	for _, p := range all {
		if p.Kind == "SETTLEMENT_OFFSET" && p.SourceApp == "coop-ledger" {
			offsets++
		}
	}
	if offsets != 3 {
		t.Errorf("offset postings = %d", offsets)
	}
	events, _ := store.UnsentEvents(ctx, a, 10)
	if len(events) != 1 || events[0].Topic != "settlement.issued" || events[0].Subject != "settlement:"+issued.ID+":issued" || events[0].Payload["household_id"] != "hh1" {
		t.Fatalf("events = %+v", events)
	}
	check(store.MarkEventSent(ctx, a, events[0].ID, 77))
	if left, _ := store.UnsentEvents(ctx, a, 10); len(left) != 0 {
		t.Error("a sent event is still waiting")
	}
	// A void after the issue marks the settlement; advances beyond the principal pass no CHECK.
	late := Posting{PostedOn: day(2026, 3, 2), Kind: "SALE", HouseholdID: "hh1", AmountVND: 7, SourceApp: "dragon-fruit", SourceRef: "ticket:T5:confirmed", SeasonCode: "V1", CreatedByName: "t"}
	check2(store.ApplyEvent(ctx, a, 20, "x", Effect{Posting: &late}))
	if got, _, _ := store.FindSettlementByID(ctx, a, issued.ID); !got.ChangedAfter {
		t.Error("the settlement was not marked as changed after issue")
	}
	if _, err := store.pool.Exec(ctx, `UPDATE settlements SET advances_vnd = principal_vnd + 1 WHERE htx_code = $1`, a); err == nil {
		t.Error("advances above the principal passed the CHECK")
	}
}

// waitForLock waits until a backend is blocked on a lock whose statement matches (a race test must know the second writer is waiting).
func waitForLock(t *testing.T, store *PgStore, like string) {
	t.Helper()
	for i := 0; i < 100; i++ {
		var n int
		if err := store.pool.QueryRow(context.Background(), `SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE $1`, like).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n > 0 {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("no backend waits on a lock like %q", like)
}

func TestPGAPostingWaitsForTheIssueOfTheSameMember(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	a := uniqueHtx("EL")
	hold, err := store.pool.Begin(ctx) // stands for an issue in progress: it holds the member's lock
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = hold.Rollback(ctx) }()
	if _, err := hold.Exec(ctx, sqlMemberLock, a, "hh1"); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		p := Posting{PostedOn: day(2026, 3, 1), Kind: "SALE", HouseholdID: "hh1", AmountVND: 5, SourceApp: "dragon-fruit", SourceRef: "ticket:L1:confirmed", CreatedByName: "t"}
		_, err := store.ApplyEvent(ctx, a, 1, "x", Effect{Posting: &p})
		done <- err
	}()
	waitForLock(t, store, "%pg_advisory_xact_lock%")
	select {
	case <-done:
		t.Fatal("the posting did not wait for the member's lock")
	default:
	}
	if err := hold.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if list, _ := store.ListPostings(ctx, a, 2026, 10); len(list) != 1 {
		t.Errorf("postings = %d", len(list))
	}
}

func TestPGAVoidRacingAnAssignmentStillReversesTheSale(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	a := uniqueHtx("EV")
	park := Unassigned{SourceApp: "dragon-fruit", SourceRef: "ticket:R1:confirmed", Kind: "SALE", AmountVND: 9_000, PostedOn: day(2026, 3, 1)}
	if ok, err := store.ApplyEvent(ctx, a, 1, "x", Effect{Park: &park}); !ok || err != nil {
		t.Fatal(ok, err)
	}
	waiting, _ := store.ListUnassigned(ctx, a)
	// The assignment is half done: the parked row is taken, its posting not yet committed.
	tx, err := store.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var ignore string
	if err := tx.QueryRow(ctx, sqlAssignDocument, a, waiting[0].ID).Scan(&ignore, &ignore, &ignore, &ignore, new(int64), new(time.Time), &ignore); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := store.ApplyEvent(ctx, a, 2, "v", Effect{Void: &Void{SourceApp: "dragon-fruit", OriginalRef: "ticket:R1:confirmed", Ref: "ticket:R1:voided"}})
		done <- err
	}()
	waitForLock(t, store, "%unassigned_documents%")
	if err := insertPosting(ctx, tx, a, assignedPosting(Unassigned{SourceApp: "dragon-fruit", SourceRef: "ticket:R1:confirmed", Kind: "SALE", AmountVND: 9_000, PostedOn: day(2026, 3, 1)}, "hh1", "Hộ Ba", "kt")); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	list, _ := store.ListPostings(ctx, a, 2026, 10)
	var sum int64
	for _, p := range list {
		sum += p.AmountVND
	}
	if len(list) != 2 || sum != 0 {
		t.Errorf("the void missed the assignment: %+v", list)
	}
}

func TestPGSeasonInUseCannotBeDeletedAndCandidatesIncludeLoanOnlyMembers(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	a := uniqueHtx("ES")
	if err := store.AddSeason(ctx, a, Season{Code: "V1", Name: "Vụ 1", StartsOn: day(2026, 1, 1), EndsOn: day(2026, 6, 30)}); err != nil {
		t.Fatal(err)
	}
	if err := store.AddSeason(ctx, a, Season{Code: "V0", Name: "Vụ 0", StartsOn: day(2025, 1, 1), EndsOn: day(2025, 6, 30)}); err != nil {
		t.Fatal(err)
	}
	// A member with only a loan (no sale, a posting with no season whose day is in V1) is a candidate.
	if err := store.AddPosting(ctx, a, Posting{PostedOn: day(2026, 2, 1), Scope: "INTERNAL", Kind: "LOAN_DISBURSEMENT", HouseholdID: "hh1", AmountVND: 100, SourceApp: "coop-finance", SourceRef: "delivery:1:confirmed", CreatedByName: "t"}); err != nil {
		t.Fatal(err)
	}
	pairs, err := store.SeasonCandidates(ctx, a, day(2026, 9, 1), 10)
	if err != nil || len(pairs) != 1 || pairs[0].SeasonCode != "V1" || pairs[0].HouseholdID != "hh1" {
		t.Fatalf("candidates = %+v %v", pairs, err)
	}
	if err := store.AddPosting(ctx, a, Posting{PostedOn: day(2026, 3, 1), Scope: "INTERNAL", Kind: "SALE", HouseholdID: "hh1", SeasonCode: "V1", AmountVND: 5, SourceApp: "manual", CreatedByName: "t"}); err != nil {
		t.Fatal(err)
	}
	if err := store.DeleteSeason(ctx, a, "V1"); !errors.Is(err, errInUse) {
		t.Errorf("deleted a season that postings use: %v", err)
	}
	if err := store.DeleteSeason(ctx, a, "V0"); err != nil {
		t.Errorf("an unused season: %v", err)
	}
}

func TestPGAManualPostingWaitsForTheMemberLockAndMarksAnIssuedSettlement(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	a := uniqueHtx("EM")
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check(store.AddSeason(ctx, a, Season{Code: "V1", Name: "Vụ 1", StartsOn: day(2026, 1, 1), EndsOn: day(2026, 6, 30)}))
	check(store.AddPosting(ctx, a, Posting{PostedOn: day(2026, 3, 1), Scope: "INTERNAL", Kind: "SALE", HouseholdID: "hh1", SeasonCode: "V1", AmountVND: 1, SourceApp: "manual", CreatedByName: "t"}))
	asOf := day(2026, 11, 30)
	st := Settlement{HouseholdID: "hh1", HouseholdName: "Hộ", SeasonCode: "V1", SalesVND: 1, NetVND: 1, CreatedByName: "ai", BasisAsOf: &asOf}
	now, _ := store.SeasonPostings(ctx, a, "hh1", "V1")
	issued, created, err := store.CreateIssuedSettlement(ctx, a, st, asOf, []string{now[0].ID}, func(id string) IssueExtras {
		return IssueExtras{Event: OutEvent{Topic: "settlement.issued", Subject: "settlement:" + id + ":issued", Payload: map[string]any{}}}
	}, func(string) error { return nil })
	if err != nil || !created {
		t.Fatal(created, err)
	}
	hold, err := store.pool.Begin(ctx) // an issue in progress for the same member
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = hold.Rollback(ctx) }()
	if _, err := hold.Exec(ctx, sqlMemberLock, a, "hh1"); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		done <- store.AddPosting(ctx, a, Posting{PostedOn: day(2026, 4, 1), Scope: "INTERNAL", Kind: "SALE", HouseholdID: "hh1", SeasonCode: "V1", AmountVND: 5, SourceApp: "manual", CreatedByName: "t"})
	}()
	waitForLock(t, store, "%pg_advisory_xact_lock%")
	select {
	case <-done:
		t.Fatal("a manual posting did not wait for the member's lock")
	default:
	}
	check(hold.Commit(ctx))
	check(<-done)
	if got, _, _ := store.FindSettlementByID(ctx, a, issued.ID); !got.ChangedAfter {
		t.Error("a manual posting after the issue did not mark the settlement")
	}
}

func TestPGManualPostingsWithNoSeasonStayOutOfTheAIBasis(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	a := uniqueHtx("EN")
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	// hh1 was settled by hand as "2026-V1" from manual postings with no season; the calendar then gets "V1-2026" over the same days.
	check(store.AddPosting(ctx, a, Posting{PostedOn: day(2026, 3, 1), Scope: "INTERNAL", Kind: "SALE", HouseholdID: "hh1", AmountVND: 100, SourceApp: "manual", CreatedByName: "t"}))
	_, err := store.CreateSettlement(ctx, a, Settlement{HouseholdID: "hh1", HouseholdName: "Hộ", SeasonCode: "2026-V1", SalesVND: 100, NetVND: 100, CreatedByName: "t"})
	check(err)
	check(store.AddSeason(ctx, a, Season{Code: "V1-2026", Name: "Vụ 1", StartsOn: day(2026, 1, 1), EndsOn: day(2026, 6, 30)}))
	if pairs, _ := store.SeasonCandidates(ctx, a, day(2026, 9, 1), 10); len(pairs) != 0 {
		t.Errorf("a member settled by hand is proposed again: %+v", pairs)
	}
	if sp, _ := store.SeasonPostings(ctx, a, "hh1", "V1-2026"); len(sp) != 0 {
		t.Errorf("manual postings with no season are in the basis: %+v", sp)
	}
	// An event posting with no season (it came before the season existed) still counts by its day, and blocks deleting the season.
	check(store.AddPosting(ctx, a, Posting{PostedOn: day(2026, 3, 2), Scope: "INTERNAL", Kind: "SALE", HouseholdID: "hh2", AmountVND: 7, SourceApp: "dragon-fruit", SourceRef: "ticket:N1:confirmed", CreatedByName: "t"}))
	if sp, _ := store.SeasonPostings(ctx, a, "hh2", "V1-2026"); len(sp) != 1 {
		t.Errorf("event posting by day = %+v", sp)
	}
	if err := store.DeleteSeason(ctx, a, "V1-2026"); !errors.Is(err, errInUse) {
		t.Errorf("deleted a season whose days hold an event posting: %v", err)
	}
}

func TestPGPurchaseTotalIsHalfOpenNetOfReversalsAndPerCooperative(t *testing.T) {
	store, ctx := pgStore(t), context.Background()
	suffix := time.Now().Format("150405.000")
	a, b := "QA"+suffix[:6]+suffix[7:], "QB"+suffix[:6]+suffix[7:]
	from, to := time.Date(2026, 10, 1, 0, 0, 0, 0, time.FixedZone("+07", 7*3600)), time.Date(2027, 1, 1, 0, 0, 0, 0, time.FixedZone("+07", 7*3600))
	if vnd, err := store.PurchaseTotal(ctx, a, from, to); err != nil || vnd != nil {
		t.Fatalf("no rows = %v, %v", vnd, err)
	}
	add := func(htx string, on time.Time, scope, kind string, vnd int64, ref string) {
		t.Helper()
		if err := store.AddPosting(ctx, htx, Posting{PostedOn: on, Scope: scope, Kind: kind, HouseholdID: "hh1", HouseholdName: "Hộ", AmountVND: vnd, SourceApp: "manual", SourceRef: ref, CreatedByName: "n"}); err != nil {
			t.Fatal(err)
		}
	}
	add(a, day(2026, 9, 30), "INTERNAL", "SALE", 1000, "r1")
	add(a, day(2026, 10, 1), "INTERNAL", "SALE", 100, "r2")
	add(a, day(2026, 11, 15), "INTERNAL", "SALE", 50, "r3")
	add(a, day(2026, 12, 31), "INTERNAL", "SALE", 20, "r4")
	add(a, day(2027, 1, 1), "INTERNAL", "SALE", 1000, "r5")
	add(a, day(2026, 11, 1), "EXTERNAL", "SALE", 5000, "r6")
	add(a, day(2026, 11, 1), "INTERNAL", "SERVICE_FEE", 700, "r7")
	add(b, day(2026, 11, 1), "INTERNAL", "SALE", 9000, "r8")
	// The reversal of r3 is a row of the same kind, the opposite sign and reverses_posting_id; the store method does not write one.
	if _, err := store.pool.Exec(ctx, `INSERT INTO postings (htx_code, posted_on, scope, kind, household_id, household_name, amount_vnd, source_app, source_ref, created_by_name, reverses_posting_id)
SELECT htx_code, '2026-11-16', scope, kind, household_id, household_name, -amount_vnd, source_app, 'r3-void', created_by_name, id FROM postings WHERE htx_code = $1 AND source_ref = 'r3'`, a); err != nil {
		t.Fatal(err)
	}
	if vnd, err := store.PurchaseTotal(ctx, a, from, to); err != nil || vnd == nil || *vnd != 120 {
		t.Errorf("Q4 = %v, %v", vnd, err)
	}
	if vnd, err := store.PurchaseTotal(ctx, b, from, to); err != nil || vnd == nil || *vnd != 9000 {
		t.Errorf("other cooperative = %v, %v", vnd, err)
	}
}
