// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/url"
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
