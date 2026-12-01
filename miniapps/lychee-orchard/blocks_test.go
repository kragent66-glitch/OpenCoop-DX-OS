// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/url"
	"strings"
	"testing"
)

func blockForm(code, household string) url.Values {
	form := url.Values{"code": {code}, "name": {"Vườn mới"}, "area_m2": {"2500"}, "tree_count": {"30"}, "variety": {""}, "puc_code": {"VN-1"}, "globalgap_cert_no": {"GG-9"}}
	if household != "-" {
		form.Set("household_id", household)
	}
	return form
}

func TestSaveBlockCopiesTheHouseholdAccount(t *testing.T) {
	server, store, _, _ := seeded(t)
	mustStatus(t, do(server, "POST", "/blocks", officer, blockForm("C1", "hh2")), 303)
	b, found, _ := store.Block(context.Background(), "LN", "C1")
	if !found || b.HouseholdID != "hh2" || b.HouseholdUserID != "farmer-2" || b.Variety != "Vải thiều Thanh Hà" || b.AreaM2 != 2500 || !b.Active {
		t.Errorf("block = %+v", b)
	}
	// an id that is not in the list of the cooperative is refused
	mustStatus(t, do(server, "POST", "/blocks", officer, blockForm("C2", "hh-other-coop")), 422)
	// clearing the household clears the account too
	mustStatus(t, do(server, "POST", "/blocks", officer, blockForm("C1", "")), 303)
	if b, _, _ := store.Block(context.Background(), "LN", "C1"); b.HouseholdID != "" || b.HouseholdUserID != "" {
		t.Errorf("block = %+v", b)
	}
}

func TestSaveBlockKeepsTheHouseholdWhenTheFormOrTheCoreLeavesItOut(t *testing.T) {
	server, store, core, _ := seeded(t)
	mustStatus(t, do(server, "POST", "/blocks", officer, blockForm("B1", "-")), 303) // the form had no household field
	if b, _, _ := store.Block(context.Background(), "LN", "B1"); b.HouseholdID != "hh1" || b.HouseholdUserID != "farmer-1" {
		t.Errorf("the household was lost: %+v", b)
	}
	core.failHouseholds = errNoCore
	mustStatus(t, do(server, "POST", "/blocks", officer, blockForm("B1", "hh2")), 502) // the core is down: no change
	mustStatus(t, do(server, "POST", "/blocks", officer, blockForm("B1", "hh1")), 303) // the same household needs no lookup
	contains(t, do(server, "GET", "/blocks", officer, nil), "Chưa đọc được danh sách nông hộ")
	if b, _, _ := store.Block(context.Background(), "LN", "B1"); b.HouseholdUserID != "farmer-1" {
		t.Errorf("block = %+v", b)
	}
}

func TestBlockValidationAndDeactivate(t *testing.T) {
	server, store, _, _ := seeded(t)
	for name, form := range map[string]url.Values{
		"bad code": blockForm("B 1", "-"), "no name": func() url.Values { f := blockForm("C3", "-"); f.Set("name", ""); return f }(),
		"area text": func() url.Values { f := blockForm("C3", "-"); f.Set("area_m2", "x"); return f }(),
	} {
		if rec := do(server, "POST", "/blocks", officer, form); rec.Code != 422 {
			t.Errorf("%s: status %d", name, rec.Code)
		}
	}
	mustStatus(t, do(server, "POST", "/blocks", farmer1, blockForm("C4", "-")), 403)
	mustStatus(t, do(server, "POST", "/blocks/B2/deactivate", officer, nil), 303)
	if b, _, _ := store.Block(context.Background(), "LN", "B2"); b.Active {
		t.Error("the block is still active")
	}
	mustStatus(t, do(server, "POST", "/blocks/B2/deactivate", farmer1, nil), 403)
	mustStatus(t, do(server, "POST", "/blocks/bad%20code/deactivate", officer, nil), 404)
}

func TestCanWrite(t *testing.T) {
	own := Block{HouseholdUserID: "f1"}
	for _, c := range []struct {
		claims Claims
		block  Block
		want   bool
	}{
		{Claims{Sub: "m", Roles: []string{"manager"}}, Block{}, true}, {Claims{Sub: "o", Roles: []string{"officer"}}, own, true},
		{Claims{Sub: "f1", Roles: []string{"farmer"}}, own, true}, {Claims{Sub: "f2", Roles: []string{"farmer"}}, own, false},
		{Claims{Sub: "", Roles: []string{"farmer"}}, Block{}, false}, {Claims{Sub: "f1", Roles: []string{"farmer"}}, Block{}, false},
	} {
		if canWrite(c.claims, c.block) != c.want {
			t.Errorf("canWrite(%+v, %+v) != %v", c.claims, c.block, c.want)
		}
	}
}

func TestProductsCatalogue(t *testing.T) {
	server, store, _, product := seeded(t)
	mustStatus(t, do(server, "POST", "/products", officer, url.Values{"name": {"Thuốc A"}, "active_ingredient": {"xyz"}, "phi_days": {"10"}}), 303)
	if products, _ := store.Products(context.Background(), "LN"); len(products) != 1 || products[0].PhiDays != 10 || products[0].ActiveIngredient != "xyz" {
		t.Errorf("products = %+v", products)
	}
	mustStatus(t, do(server, "POST", "/products", officer, url.Values{"name": {"B"}, "active_ingredient": {"x"}, "phi_days": {"91"}}), 422)
	mustStatus(t, do(server, "POST", "/products", officer, url.Values{"name": {"B"}, "active_ingredient": {"x"}, "phi_days": {"x"}}), 422)
	mustStatus(t, do(server, "POST", "/products/"+product.ID+"/approval", officer, url.Values{"approved": {"false"}}), 303)
	if products, _ := store.Products(context.Background(), "LN"); products[0].Approved {
		t.Error("still approved")
	}
	mustStatus(t, do(server, "POST", "/products/"+product.ID+"/approval", officer, url.Values{"approved": {"maybe"}}), 422)
	mustStatus(t, do(server, "POST", "/products/"+product.ID+"/approval", farmer1, url.Values{"approved": {"true"}}), 403)
}

// I-1: while the core answers, the account is copied again at every save, so a new account takes the write right and the old one loses it.
func TestSaveBlockRefreshesTheAccountOfTheSameHousehold(t *testing.T) {
	server, store, core, _ := seeded(t)
	core.households[0].KeycloakUserID = "farmer-1b" // the household got a new account
	mustStatus(t, do(server, "POST", "/blocks", officer, blockForm("B1", "hh1")), 303)
	if b, _, _ := store.Block(context.Background(), "LN", "B1"); b.HouseholdID != "hh1" || b.HouseholdUserID != "farmer-1b" {
		t.Errorf("block = %+v", b)
	}
	// the old account has lost the right, the new one has it
	product, _ := store.SaveProduct(context.Background(), "LN", Product{Name: "Thuốc Z", ActiveIngredient: "z", PhiDays: 1}, nil)
	mustStatus(t, do(server, "POST", "/sprays", farmer1, sprayForm("B1", "2026-12-01", product.ID)), 403)
	mustStatus(t, do(server, "POST", "/sprays", userToken("farmer-1b", "Mới", "LN", "farmer"), sprayForm("B1", "2026-12-01", product.ID)), 303)
	// a household that had no account at first and got one later
	core.households = append(core.households, Household{ID: "hh3", Name: "Hộ Ba"})
	mustStatus(t, do(server, "POST", "/blocks", officer, blockForm("C9", "hh3")), 303)
	core.households[2].KeycloakUserID = "farmer-3"
	mustStatus(t, do(server, "POST", "/blocks", officer, blockForm("C9", "hh3")), 303)
	if b, _, _ := store.Block(context.Background(), "LN", "C9"); b.HouseholdUserID != "farmer-3" {
		t.Errorf("block = %+v", b)
	}
	// core down: the old value stays
	core.failHouseholds = errNoCore
	core.households[2].KeycloakUserID = "someone-else"
	mustStatus(t, do(server, "POST", "/blocks", officer, blockForm("C9", "hh3")), 303)
	if b, _, _ := store.Block(context.Background(), "LN", "C9"); b.HouseholdUserID != "farmer-3" {
		t.Errorf("the account changed while the core was down: %+v", b)
	}
}

// A change of household changes who may write on the block, so it is audited; nothing is changed when the core does not take the entry.
func TestHouseholdChangeIsAudited(t *testing.T) {
	server, store, core, _ := seeded(t)
	mustStatus(t, do(server, "POST", "/blocks", officer, blockForm("B1", "hh1")), 303) // same household: no entry
	if len(core.audits) != 0 {
		t.Fatalf("audits = %v", core.ops())
	}
	mustStatus(t, do(server, "POST", "/blocks", officer, blockForm("B1", "hh2")), 303)
	if got := core.ops(); len(got) != 1 || got[0] != "BLOCK_HOUSEHOLD_CHANGED block:B1" {
		t.Fatalf("audits = %v", got)
	}
	if d := core.audits[0].Details; d["from_household_id"] != "hh1" || d["to_household_id"] != "hh2" {
		t.Errorf("details = %v", d)
	}
	mustStatus(t, do(server, "POST", "/blocks", officer, blockForm("B1", "")), 303) // cleared
	if len(core.audits) != 2 || core.audits[1].Details["to_household_id"] != "" {
		t.Errorf("audits = %v", core.audits)
	}
	core.failAudit = errNoCore
	mustStatus(t, do(server, "POST", "/blocks", officer, blockForm("B1", "hh1")), 502)
	if b, _, _ := store.Block(context.Background(), "LN", "B1"); b.HouseholdID != "" {
		t.Errorf("the household changed without its audit entry: %+v", b)
	}
}

// A token of another cooperative sees and changes nothing of LN.
func TestAnotherCooperativeCannotReachTheBlocksOfThisOne(t *testing.T) {
	server, store, core, product := seeded(t)
	ctx := context.Background()
	sprayed, err := store.RecordSpray(ctx, "LN", SprayInput{BlockCode: "B1", SprayedOn: "2026-12-01", ProductID: product.ID, DoseAmount: 1, DoseUnit: "G_PER_16L", Tanks: 1}, "2026-12-01", nil)
	if err != nil {
		t.Fatal(err)
	}
	other := userToken("m-other", "Quản lý khác", "OTHER", "manager")
	rec := do(server, "GET", "/blocks", other, nil)
	mustStatus(t, rec, 200)
	if strings.Contains(rec.Body.String(), "Vườn 1") || strings.Contains(rec.Body.String(), "B1") {
		t.Error("the other cooperative sees a block of LN")
	}
	for _, path := range []string{"/sprays", "/lots", "/products", "/batches"} {
		if body := do(server, "GET", path, other, nil).Body.String(); strings.Contains(body, "B1") || strings.Contains(body, "Thuốc A") {
			t.Errorf("%s shows data of LN", path)
		}
	}
	mustStatus(t, do(server, "POST", "/lots", other, lotForm("B1", "2026-12-01", "10")), 422) // no such block there
	core.audits = nil
	mustStatus(t, do(server, "POST", "/sprays/"+sprayed.Spray.ID+"/void", other, url.Values{"reason": {"x"}}), 422)
	mustStatus(t, do(server, "POST", "/blocks/B1/deactivate", other, nil), 303) // writes OTHER's own (empty) table
	if sprays, _ := store.Sprays(ctx, "LN", "", 10); len(sprays) != 1 || sprays[0].Voided {
		t.Errorf("the spray of LN was voided: %+v", sprays)
	}
	if b, _, _ := store.Block(ctx, "LN", "B1"); !b.Active {
		t.Error("the block of LN was stopped")
	}
	if len(core.audits) != 0 {
		t.Errorf("audits = %v", core.ops())
	}
}

func TestBlockNumbersAndNamesAreCheckedBeforeAnyAudit(t *testing.T) {
	server, store, core, _ := seeded(t)
	for name, change := range map[string]func(url.Values){
		"area over int4": func(f url.Values) { f.Set("area_m2", "3000000000") }, "trees over int4": func(f url.Values) { f.Set("tree_count", "2147483648") },
		"long name": func(f url.Values) { f.Set("name", strings.Repeat("x", 81)) },
	} {
		form := blockForm("B1", "hh2") // a household change: the audit must not be written for a block that is refused
		change(form)
		mustStatus(t, do(server, "POST", "/blocks", officer, form), 422)
		if len(core.audits) != 0 {
			t.Fatalf("%s: audited %v", name, core.ops())
		}
		if b, _, _ := store.Block(context.Background(), "LN", "B1"); b.HouseholdID != "hh1" {
			t.Fatalf("%s: block changed %+v", name, b)
		}
	}
}
