// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/url"
	"testing"
)

func sprayForm(block, day, product string) url.Values {
	return url.Values{"block_code": {block}, "sprayed_on": {day}, "product_id": {product}, "dose_amount": {"5"}, "dose_unit": {"ML_PER_16L"}, "tanks": {"2"}}
}

func TestFarmerSpraysOnlyOnTheBlockOfTheirHousehold(t *testing.T) {
	server, store, _, product := seeded(t)
	mustStatus(t, do(server, "POST", "/sprays", farmer2, sprayForm("B1", "2026-12-01", product.ID)), 403) // another household's block
	mustStatus(t, do(server, "POST", "/sprays", farmer1, sprayForm("B2", "2026-12-01", product.ID)), 403) // a block without a household
	mustStatus(t, do(server, "POST", "/sprays", farmer1, sprayForm("B1", "2026-12-01", product.ID)), 303) // their own
	mustStatus(t, do(server, "POST", "/sprays", officer, sprayForm("B2", "2026-12-01", product.ID)), 303) // the office writes anywhere
	mustStatus(t, do(server, "POST", "/sprays", manager, sprayForm("B1", "2026-12-01", product.ID)), 303)
	sprays, _ := store.Sprays(context.Background(), "LN", "", 10)
	if len(sprays) != 3 || sprays[len(sprays)-1].RecordedByName == "" {
		t.Errorf("sprays = %+v", sprays)
	}
}

func TestFarmerFormOffersOnlyTheirBlocks(t *testing.T) {
	server, _, _, _ := seeded(t)
	rec := do(server, "GET", "/sprays", farmer1, nil)
	contains(t, rec, "B1: Vườn 1")
	if body := rec.Body.String(); contains2(body, "B2: Vườn 2") {
		t.Error("the farmer's form offers a block of nobody")
	}
	if body := do(server, "GET", "/sprays", farmer2, nil).Body.String(); contains2(body, "B1: Vườn 1") {
		t.Error("the form of another farmer offers B1")
	}
	contains(t, do(server, "GET", "/sprays", officer, nil), "B1: Vườn 1", "B2: Vườn 2")
}

func contains2(body, part string) bool { return len(body) >= len(part) && indexOf(body, part) >= 0 }

func indexOf(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}

func TestSprayWindowAndUnapprovedProduct(t *testing.T) {
	server, store, _, product := seeded(t)
	rec := do(server, "POST", "/sprays", officer, sprayForm("B1", "2026-11-23", product.ID))
	mustStatus(t, rec, 400)
	contains(t, rec, "Ngày phun phải từ 24/11/2026 đến 01/12/2026.")
	mustStatus(t, do(server, "POST", "/sprays", officer, sprayForm("B1", "2026-12-02", product.ID)), 400)
	mustStatus(t, do(server, "POST", "/sprays", officer, sprayForm("B1", "2026-11-24", product.ID)), 303)
	_ = store.SetApproval(context.Background(), "LN", product.ID, false)
	mustStatus(t, do(server, "POST", "/sprays", officer, sprayForm("B1", "2026-12-01", product.ID)), 422)
	mustStatus(t, do(server, "POST", "/sprays", officer, url.Values{"block_code": {"B1"}}), 422)
}

func TestSprayThatCoversAnEarlierLotFlagsAndAuditsIt(t *testing.T) {
	server, store, core, product := seeded(t)
	mustStatus(t, do(server, "POST", "/lots", officer, lotForm("B1", "2026-11-30", "100")), 303)
	core.audits = nil
	mustStatus(t, do(server, "POST", "/sprays", officer, sprayForm("B1", "2026-12-01", product.ID)), 303)
	if got := core.ops(); len(got) != 1 || got[0] != "PHI_BREACH_FOUND lot:B1-261130-1" || core.audits[0].Details["spray_id"] == "" {
		t.Fatalf("audits = %v %v", got, core.audits)
	}
	if lots, _ := store.Lots(context.Background(), "LN", 10); !lots[0].PhiBreach {
		t.Error("the lot was not flagged")
	}
	// a spray that covers no lot audits nothing
	core.audits = nil
	mustStatus(t, do(server, "POST", "/sprays", officer, sprayForm("B2", "2026-12-01", product.ID)), 303)
	if len(core.audits) != 0 {
		t.Errorf("audits = %v", core.ops())
	}
}

func TestVoidIsForTheManagerAndLiftsTheFlag(t *testing.T) {
	server, store, core, product := seeded(t)
	mustStatus(t, do(server, "POST", "/lots", officer, lotForm("B1", "2026-11-30", "100")), 303)
	mustStatus(t, do(server, "POST", "/sprays", officer, sprayForm("B1", "2026-12-01", product.ID)), 303)
	sprays, _ := store.Sprays(context.Background(), "LN", "", 10)
	path := "/sprays/" + sprays[0].ID + "/void"
	core.audits = nil
	mustStatus(t, do(server, "POST", path, officer, url.Values{"reason": {"ghi nhầm"}}), 403)
	mustStatus(t, do(server, "POST", path, farmer1, url.Values{"reason": {"ghi nhầm"}}), 403)
	mustStatus(t, do(server, "POST", path, manager, url.Values{"reason": {""}}), 422)
	if len(core.audits) != 0 {
		t.Fatalf("a refused void audited %v", core.ops())
	}
	mustStatus(t, do(server, "POST", path, manager, url.Values{"reason": {"ghi nhầm"}}), 303)
	if got := core.ops(); len(got) != 2 || got[0] != "SPRAY_VOIDED spray:"+sprays[0].ID || got[1] != "PHI_BREACH_CLEARED lot:B1-261130-1" {
		t.Fatalf("audits = %v", got)
	}
	if lots, _ := store.Lots(context.Background(), "LN", 10); lots[0].PhiBreach {
		t.Error("the flag was not lifted")
	}
	mustStatus(t, do(server, "POST", path, manager, url.Values{"reason": {"lại"}}), 422) // already void
	mustStatus(t, do(server, "POST", "/sprays/not-a-uuid/void", manager, url.Values{"reason": {"x"}}), 422)
}

func TestCoreFailureOnASprayIs502AndStoresNothing(t *testing.T) {
	server, store, core, product := seeded(t)
	mustStatus(t, do(server, "POST", "/lots", officer, lotForm("B1", "2026-11-30", "100")), 303)
	core.failAudit = errNoCore
	mustStatus(t, do(server, "POST", "/sprays", officer, sprayForm("B1", "2026-12-01", product.ID)), 502)
	if sprays, _ := store.Sprays(context.Background(), "LN", "", 10); len(sprays) != 0 {
		t.Errorf("a spray was kept: %+v", sprays)
	}
	if lots, _ := store.Lots(context.Background(), "LN", 10); lots[0].PhiBreach {
		t.Error("the flag survived the rollback")
	}
}

// NaN and Inf parse without an error and slip past `<= 0 || > max`; the forms must refuse them and store nothing.
func TestNonFiniteSprayDoseIsRefused(t *testing.T) {
	server, store, core, product := seeded(t)
	for _, dose := range []string{"NaN", "Inf", "-Inf", "+Inf", "1e999", "0.004"} {
		form := sprayForm("B1", "2026-12-01", product.ID)
		form.Set("dose_amount", dose)
		rec := do(server, "POST", "/sprays", officer, form)
		mustStatus(t, rec, 422)
		contains(t, rec, "Liều pha")
		if sprays, _ := store.Sprays(context.Background(), "LN", "", 10); len(sprays) != 0 {
			t.Fatalf("dose %q stored %+v", dose, sprays)
		}
	}
	if len(core.audits) != 0 {
		t.Errorf("audits = %v", core.ops())
	}
}
