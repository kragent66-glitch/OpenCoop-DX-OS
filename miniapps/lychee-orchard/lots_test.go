// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"fmt"
	"net/url"
	"testing"
	"time"
)

func lotForm(block, day, kg string) url.Values {
	return url.Values{"block_code": {block}, "harvested_on": {day}, "quantity_kg": {kg}}
}

func TestLotInThePhiPeriodIsRefusedWithoutAudit(t *testing.T) {
	server, store, core, product := seeded(t)
	if _, err := store.RecordSpray(context.Background(), "LN", SprayInput{BlockCode: "B1", SprayedOn: "2026-11-30", ProductID: product.ID, DoseAmount: 5, DoseUnit: "ML_PER_16L", Tanks: 1}, "2026-12-01", nil); err != nil {
		t.Fatal(err)
	}
	rec := do(server, "POST", "/lots", officer, lotForm("B1", "2026-12-01", "100"))
	mustStatus(t, rec, 409)
	contains(t, rec, "Khối B1 còn trong thời gian cách ly đến 07/12/2026 (thuốc Thuốc A); chưa thu được.")
	if len(core.audits) != 0 {
		t.Errorf("audited %v", core.ops())
	}
	if lots, _ := store.Lots(context.Background(), "LN", 10); len(lots) != 0 {
		t.Errorf("a lot was stored: %+v", lots)
	}
}

func TestLotOfAClearBlockIsRecordedAndAudited(t *testing.T) {
	server, store, core, _ := seeded(t)
	rec := do(server, "POST", "/lots", officer, lotForm("B1", "2026-12-01", "100"))
	mustStatus(t, rec, 303)
	if got := core.ops(); len(got) != 1 || got[0] != "HARVEST_LOT_RECORDED lot:B1-261201-1" {
		t.Fatalf("audits = %v", got)
	}
	if d := core.audits[0].Details; d["quantity_kg"] != 100 || d["block_code"] != "B1" {
		t.Errorf("details = %v", d)
	}
	lots, _ := store.Lots(context.Background(), "LN", 10)
	if len(lots) != 1 || lots[0].RecordedByName != "Cán Bộ" || lots[0].PUC != "VN-PUC-1" || lots[0].Source != "form" {
		t.Errorf("lots = %+v", lots)
	}
}

func TestLotWindowFourDaysBackIsA400WithTheRange(t *testing.T) {
	server, _, core, _ := seeded(t)
	for _, day := range []string{"2026-11-27", "2026-12-02", "junk", ""} {
		rec := do(server, "POST", "/lots", officer, lotForm("B1", day, "100"))
		mustStatus(t, rec, 400)
		contains(t, rec, "Ngày thu hoạch phải từ 28/11/2026 đến 01/12/2026.")
	}
	mustStatus(t, do(server, "POST", "/lots", officer, lotForm("B1", "2026-11-28", "100")), 303) // today - 3 passes
	if len(core.audits) != 1 {
		t.Errorf("audits = %v", core.ops())
	}
}

// Review Focus 3: the server clock is turned into the Vietnam day before any window or gate is applied.
func TestTodayIsTheVietnamDayNotTheUTCDay(t *testing.T) {
	server, _, _, _ := seeded(t)
	server.cfg.Now = func() time.Time { return time.Date(2026, 12, 1, 17, 30, 0, 0, time.UTC) } // already 2 December in Vietnam
	mustStatus(t, do(server, "POST", "/lots", officer, lotForm("B1", "2026-12-02", "10")), 303)
	rec := do(server, "POST", "/lots", officer, lotForm("B1", "2026-11-28", "10"))
	mustStatus(t, rec, 400)
	contains(t, rec, "29/11/2026 đến 02/12/2026")
}

func TestLotBadInputAndRoles(t *testing.T) {
	server, _, _, _ := seeded(t)
	mustStatus(t, do(server, "POST", "/lots", officer, lotForm("B1", "2026-12-01", "abc")), 422)
	mustStatus(t, do(server, "POST", "/lots", officer, lotForm("B1", "2026-12-01", "0")), 422)
	mustStatus(t, do(server, "POST", "/lots", officer, lotForm("NOPE", "2026-12-01", "5")), 422)
	mustStatus(t, do(server, "POST", "/lots", farmer1, lotForm("B1", "2026-12-01", "5")), 403)
}

func TestCoreFailureOnALotIs502AndStoresNothing(t *testing.T) {
	server, store, core, _ := seeded(t)
	core.failAudit = errNoCore
	rec := do(server, "POST", "/lots", officer, lotForm("B1", "2026-12-01", "100"))
	mustStatus(t, rec, 502)
	contains(t, rec, "Lõi chưa nhận được, chưa ghi; thử lại")
	if lots, _ := store.Lots(context.Background(), "LN", 10); len(lots) != 0 {
		t.Errorf("a lot was kept: %+v", lots)
	}
}

// The core call inside a hook has its own short deadline, so a core that does not answer cannot hold the block lock for the whole request.
func TestHookCoreCallHasItsOwnTimeoutAndAnswers502(t *testing.T) {
	old := coreHookTimeout
	coreHookTimeout = 20 * time.Millisecond
	defer func() { coreHookTimeout = old }()
	server, store, core, _ := seeded(t)
	core.slow = true
	started := time.Now()
	rec := do(server, "POST", "/lots", officer, lotForm("B1", "2026-12-01", "100"))
	mustStatus(t, rec, 502)
	contains(t, rec, "Lõi chưa nhận được, chưa ghi; thử lại")
	if time.Since(started) > 2*time.Second {
		t.Errorf("the hook waited %v", time.Since(started))
	}
	if lots, _ := store.Lots(context.Background(), "LN", 10); len(lots) != 0 {
		t.Errorf("a lot was kept: %+v", lots)
	}
}

// A deadline that ends a wait for the block lock (or any query) is a "try again", not a server bug.
func TestDeadlineErrorsAre502(t *testing.T) {
	for _, err := range []error{context.DeadlineExceeded, fmt.Errorf("lock: %w", context.DeadlineExceeded)} {
		if status, msg := failure(err); status != 502 || msg != coreNotAcceptedText {
			t.Errorf("failure(%v) = %d %q", err, status, msg)
		}
	}
}
