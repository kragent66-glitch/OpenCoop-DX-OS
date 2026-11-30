// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"net/url"
	"testing"
)

func TestDefaultMarketsAreAddedOnceAndKeepChanges(t *testing.T) {
	server, store, _ := newTestServer(t)
	mustStatus(t, do(server, "POST", "/manage/markets", manager, url.Values{"code": {"VN"}, "name_vi": {"Chợ trong nước"}, "active": {"on"}}), http.StatusSeeOther)
	mustStatus(t, do(server, "POST", "/manage/markets/defaults", manager, url.Values{}), http.StatusSeeOther)
	mustStatus(t, do(server, "POST", "/manage/markets/defaults", manager, url.Values{}), http.StatusSeeOther)
	if n := len(store.markets["BT"]); n != 6 {
		t.Fatalf("markets = %d, want 6", n)
	}
	if store.markets["BT"]["VN"].NameVI != "Chợ trong nước" {
		t.Error("the defaults replaced a market the cooperative had")
	}
	if eu := store.markets["BT"]["EU"]; !eu.RequiresPUC || !eu.RequiresPHC {
		t.Errorf("EU = %+v", eu)
	}
	if len(store.markets["TC"]) != 0 {
		t.Error("another cooperative got markets")
	}
}

func TestMarketFormIsChecked(t *testing.T) {
	server, store, _ := newTestServer(t)
	for _, form := range []url.Values{
		{"code": {"V"}, "name_vi": {"x"}},
		{"code": {"V1"}, "name_vi": {"x"}},
		{"code": {"VN"}, "name_vi": {""}},
	} {
		mustStatus(t, do(server, "POST", "/manage/markets", officer, form), http.StatusUnprocessableEntity)
	}
	mustStatus(t, do(server, "POST", "/manage/markets", officer, url.Values{"code": {"cn"}, "name_vi": {"Trung Quốc"}, "requires_puc": {"on"}}), http.StatusSeeOther)
	if m := store.markets["BT"]["CN"]; !m.RequiresPUC || m.RequiresPHC || m.Active {
		t.Errorf("CN = %+v (lower case is raised, unchecked boxes are false)", m)
	}
}

func seedMarkets(store *fakeStore, htx string) {
	for _, m := range defaultMarkets {
		_ = store.SaveMarket(nil, htx, m)
	}
}

func TestGrowingAreaFormIsChecked(t *testing.T) {
	server, store, _ := newTestServer(t)
	seedMarkets(store, "BT")
	good := url.Values{"code": {"BT-HTN-001"}, "valid_from": {"2026-01-01"}, "valid_to": {"2027-12-31"}, "markets": {"EU", "CN"}}
	mustStatus(t, do(server, "POST", "/manage/codes/puc", manager, good), http.StatusSeeOther)
	area := store.areas["BT"]["BT-HTN-001"]
	if len(area.AllowedMarkets) != 2 || area.AllowedMarkets[0] != "CN" || area.AllowedMarkets[1] != "EU" {
		t.Errorf("markets = %v, want [CN EU] in catalogue order", area.AllowedMarkets)
	}
	for name, change := range map[string][2]string{
		"bad code":       {"code", "BT HTN"},
		"ends first":     {"valid_to", "2025-12-31"},
		"unknown market": {"markets", "XX"},
		"no start":       {"valid_from", ""},
	} {
		form := url.Values{}
		for k, v := range good {
			form[k] = v
		}
		form.Set(change[0], change[1])
		if rec := do(server, "POST", "/manage/codes/puc", manager, form); rec.Code != http.StatusUnprocessableEntity {
			t.Errorf("%s: status %d", name, rec.Code)
		}
	}
}

func TestFacilityFormIsChecked(t *testing.T) {
	server, store, _ := newTestServer(t)
	seedMarkets(store, "BT")
	mustStatus(t, do(server, "POST", "/manage/codes/phc", officer, url.Values{"code": {"BT-PHC-01"}, "name": {"Nhà đóng gói Hàm Thuận"},
		"valid_to": {"2027-06-30"}, "markets": {"CN", "EU"}}), http.StatusSeeOther)
	if f := store.facilities["BT"]["BT-PHC-01"]; f.Name != "Nhà đóng gói Hàm Thuận" || len(f.AllowedMarkets) != 2 {
		t.Errorf("facility = %+v", f)
	}
	mustStatus(t, do(server, "POST", "/manage/codes/phc", officer, url.Values{"code": {"P"}, "name": {""}, "valid_to": {"2027-06-30"}}), http.StatusUnprocessableEntity)
	mustStatus(t, do(server, "POST", "/manage/codes/phc", officer, url.Values{"code": {"P"}, "name": {"x"}, "valid_to": {"nope"}}), http.StatusUnprocessableEntity)
}

func TestCodesPageMarksExpiredCodes(t *testing.T) {
	server, store, _ := newTestServer(t)
	seedMarkets(store, "BT")
	_ = store.SaveGrowingArea(bg, "BT", GrowingArea{Code: "OLD", ValidFrom: day("2024-01-01"), ValidTo: day("2025-01-01")})
	_ = store.SaveGrowingArea(bg, "BT", GrowingArea{Code: "NEW", ValidFrom: day("2026-01-01"), ValidTo: day("2027-01-01")})
	rec := do(server, "GET", "/manage/codes", manager, nil)
	mustStatus(t, rec, http.StatusOK)
	mustContain(t, rec, "OLD", "NEW", "Hết hạn")
}

var pdfBytes = []byte("%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n")

func TestCertificateUploadSniffsTheFileAndKeepsTheKey(t *testing.T) {
	server, store, core := newTestServer(t)
	_ = store.SaveGrowingArea(bg, "BT", GrowingArea{Code: "BT-HTN-001", ValidFrom: day("2026-01-01"), ValidTo: day("2027-01-01")})
	rec := upload(server, "/manage/codes/puc/BT-HTN-001/certificate", manager, "chung nhan cua toi.pdf", pdfBytes)
	mustStatus(t, rec, http.StatusOK)
	mustContain(t, rec, "đang được quét virus")
	if len(core.uploads) != 1 || core.uploads[0].name != "puc-BT-HTN-001.pdf" || core.uploads[0].ctype != "application/pdf" || core.uploads[0].who.Authorization != manager {
		t.Fatalf("uploads = %+v", core.uploads)
	}
	if store.areas["BT"]["BT-HTN-001"].CertFileKey == "" {
		t.Error("the key was not kept")
	}
	// A text file named .pdf is refused: the type comes from the bytes, not from the name.
	mustStatus(t, upload(server, "/manage/codes/puc/BT-HTN-001/certificate", manager, "x.pdf", []byte("hello, not a pdf")), http.StatusUnprocessableEntity)
	// Unknown codes and other cooperatives' codes are 404 before the core hears of them.
	mustStatus(t, upload(server, "/manage/codes/puc/NOPE/certificate", manager, "x.pdf", pdfBytes), http.StatusNotFound)
	mustStatus(t, upload(server, "/manage/codes/puc/BT-HTN-001/certificate", userToken("u", "U", "TC", "manager"), "x.pdf", pdfBytes), http.StatusNotFound)
	if len(core.uploads) != 1 {
		t.Errorf("the core got %d uploads, want 1", len(core.uploads))
	}
}

func TestCertificateUploadFailureKeepsTheOldKey(t *testing.T) {
	server, store, core := newTestServer(t)
	_ = store.SaveFacility(bg, "BT", Facility{Code: "PHC1", Name: "x", ValidTo: day("2027-01-01")})
	_, _ = store.SetFacilityCert(bg, "BT", "PHC1", "old-key")
	core.uploadErr = errNoCore
	mustStatus(t, upload(server, "/manage/codes/phc/PHC1/certificate", officer, "x.pdf", pdfBytes), http.StatusBadGateway)
	if store.facilities["BT"]["PHC1"].CertFileKey != "old-key" {
		t.Error("a failed upload changed the key")
	}
}

func TestCertificateIsHandedOutOnlyWhenClean(t *testing.T) {
	server, store, core := newTestServer(t)
	_ = store.SaveGrowingArea(bg, "BT", GrowingArea{Code: "A", ValidFrom: day("2026-01-01"), ValidTo: day("2027-01-01")})
	mustStatus(t, do(server, "GET", "/manage/codes/puc/A/certificate", manager, nil), http.StatusNotFound) // no file yet
	_, _ = store.SetGrowingAreaCert(bg, "BT", "A", "k1")
	core.fileStatus = map[string]string{"k1": FilePending}
	mustStatus(t, do(server, "GET", "/manage/codes/puc/A/certificate", manager, nil), http.StatusConflict)
	core.fileStatus["k1"] = FileQuarantined
	mustContain(t, do(server, "GET", "/manage/codes/puc/A/certificate", manager, nil), "cách ly")
	core.fileStatus["k1"] = FileClean
	rec := do(server, "GET", "/manage/codes/puc/A/certificate", manager, nil)
	mustStatus(t, rec, http.StatusSeeOther)
	if rec.Header().Get("Location") != "https://files.example.org/k1" {
		t.Errorf("location = %q", rec.Header().Get("Location"))
	}
	core.downloadErr = &CoreError{Status: http.StatusConflict, Code: "FILE_NOT_CLEAN"}
	mustStatus(t, do(server, "GET", "/manage/codes/puc/A/certificate", manager, nil), http.StatusConflict)
}

func TestUploadBodyLimitOnlyForUploads(t *testing.T) {
	server, store, _ := newTestServer(t)
	_ = store.SaveGrowingArea(bg, "BT", GrowingArea{Code: "A", ValidFrom: day("2026-01-01"), ValidTo: day("2027-01-01")})
	big := make([]byte, maxFormBody*4)
	copy(big, pdfBytes)
	mustStatus(t, upload(server, "/manage/codes/puc/A/certificate", manager, "x.pdf", big), http.StatusOK)
	// The same size as a plain form is refused: only the upload routes get the larger limit.
	form := url.Values{"code": {string(make([]byte, maxFormBody*2))}}
	mustStatus(t, do(server, "POST", "/manage/markets", manager, form), http.StatusBadRequest)
}
