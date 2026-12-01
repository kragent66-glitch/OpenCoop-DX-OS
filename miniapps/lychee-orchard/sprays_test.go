// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/url"
	"strings"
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
	_ = store.SetApproval(context.Background(), "LN", product.ID, false, nil)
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

// A lot flagged after its export batch closed is a recall-class signal: the audit names the batch and the office is told once.
func TestBreachOnAClosedBatchNotifiesOnce(t *testing.T) {
	server, store, core, product := seeded(t)
	batch, lot := batchWithLot(t, server, store, "JP")
	mustStatus(t, do(server, "POST", "/batches/"+batch.Code+"/close", manager, nil), 303)
	core.audits, core.notified = nil, nil
	mustStatus(t, do(server, "POST", "/sprays", officer, sprayForm("B1", "2026-12-01", product.ID)), 303)
	if len(core.audits) != 1 || core.audits[0].Op != "PHI_BREACH_FOUND" {
		t.Fatalf("audits = %v", core.ops())
	}
	if d := core.audits[0].Details; d["batch_code"] != batch.Code || d["batch_status"] != "CLOSED" || d["spray_id"] == "" {
		t.Errorf("details = %v", d)
	}
	if len(core.notified) != 1 {
		t.Fatalf("notified = %+v", core.notified)
	}
	n := core.notified[0]
	if len(n.Users) != 0 || len(n.Roles) != 2 || n.Roles[0] != "officer" || n.Roles[1] != "manager" || !strings.Contains(n.Body, batch.Code) || !strings.Contains(n.Body, lot.Code) {
		t.Errorf("notification = %+v", n)
	}
	// a lot in a batch that is still open is named in the audit but nobody is notified
	open, _ := store.CreateBatch(context.Background(), "LN", BatchInput{Market: "JP"}, "2026-12-01")
	other, _ := store.RecordLot(context.Background(), "LN", LotInput{BlockCode: "B2", HarvestedOn: "2026-11-30", QuantityKg: 10, Source: "form"}, "2026-12-01", nil)
	mustStatus(t, do(server, "POST", "/batches/"+open.Code+"/lots", officer, url.Values{"lot_code": {other.Code}}), 303)
	core.audits, core.notified = nil, nil
	mustStatus(t, do(server, "POST", "/sprays", officer, sprayForm("B2", "2026-12-01", product.ID)), 303)
	if len(core.audits) != 1 || core.audits[0].Details["batch_code"] != open.Code || core.audits[0].Details["batch_status"] != "OPEN" || len(core.notified) != 0 {
		t.Errorf("open batch: audits %v notified %v", core.audits, core.notified)
	}
	// a spray that flags nothing new tells nobody again
	core.notified = nil
	mustStatus(t, do(server, "POST", "/sprays", officer, sprayForm("B1", "2026-12-01", product.ID)), 303)
	if len(core.notified) != 0 {
		t.Errorf("notified again: %+v", core.notified)
	}
}

func TestProductAndIrradiationChangesAreAudited(t *testing.T) {
	server, store, core, _ := seeded(t)
	ctx := context.Background()
	core.audits = nil
	post := func(phi string) {
		mustStatus(t, do(server, "POST", "/products", officer, url.Values{"name": {"Thuốc B"}, "active_ingredient": {"b"}, "phi_days": {phi}}), 303)
	}
	post("10")
	products, _ := store.Products(ctx, "LN")
	var b Product
	for _, p := range products {
		if p.Name == "Thuốc B" {
			b = p
		}
	}
	post("10") // nothing changed: no entry
	post("3")
	if got := core.ops(); len(got) != 2 || got[0] != "SPRAY_PRODUCT_CHANGED product:"+b.ID || got[1] != got[0] {
		t.Fatalf("audits = %v", got)
	}
	if d := core.audits[0].Details; d["from_phi_days"] != nil || d["to_phi_days"] != 10 || d["to_approved"] != true || d["changed_by_sub"] != "o1" {
		t.Errorf("new product details = %v", d)
	}
	if d := core.audits[1].Details; d["from_phi_days"] != 10 || d["to_phi_days"] != 3 || d["from_approved"] != true || d["to_approved"] != true {
		t.Errorf("change details = %v", d)
	}
	core.audits = nil
	path := "/products/" + b.ID + "/approval"
	mustStatus(t, do(server, "POST", path, officer, url.Values{"approved": {"false"}}), 303)
	mustStatus(t, do(server, "POST", path, officer, url.Values{"approved": {"false"}}), 303) // same again: no entry
	if len(core.audits) != 1 || core.audits[0].Details["from_approved"] != true || core.audits[0].Details["to_approved"] != false || core.audits[0].Details["to_phi_days"] != 3 {
		t.Fatalf("approval audits = %v %v", core.ops(), core.audits)
	}
	// the core refuses: the change is not made
	core.failAudit = errNoCore
	mustStatus(t, do(server, "POST", path, officer, url.Values{"approved": {"true"}}), 502)
	mustStatus(t, do(server, "POST", "/products", officer, url.Values{"name": {"Thuốc B"}, "active_ingredient": {"b"}, "phi_days": {"0"}}), 502)
	products, _ = store.Products(ctx, "LN")
	for _, p := range products {
		if p.Name == "Thuốc B" && (p.Approved || p.PhiDays != 3) {
			t.Errorf("changed without its audit entry: %+v", p)
		}
	}
	core.failAudit = nil
	core.audits = nil
	us, _ := batchWithLot(t, server, store, "US")
	mustStatus(t, do(server, "POST", "/batches/"+us.Code+"/irradiation", officer, irradiationForm()), 303)
	if got := core.ops(); len(got) != 1 || got[0] != "IRRADIATION_RECORDED batch:"+us.Code {
		t.Fatalf("irradiation audits = %v", got)
	}
	if d := core.audits[0].Details; d["dose_kgy"] != 0.4 || d["irradiated_on"] != "2026-11-30" || d["recorded_by_sub"] != "o1" {
		t.Errorf("irradiation details = %v", d)
	}
	core.failAudit = errNoCore
	us2, _ := store.CreateBatch(ctx, "LN", BatchInput{Market: "US"}, "2026-12-01")
	mustStatus(t, do(server, "POST", "/batches/"+us2.Code+"/irradiation", officer, irradiationForm()), 502)
	if got, _, _, _ := store.Batch(ctx, "LN", us2.Code); got.Irradiation != nil {
		t.Errorf("irradiation stored without its audit entry: %+v", got.Irradiation)
	}
}
