// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"bytes"
	"context"
	"mime/multipart"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

// healthFixture: canal K1 with A1 (household hh1, account kc1) and A2 (hh2, kc2), canal K2 with B1 (hh3, kc3);
// approved drug D1 (5 days), unapproved D2. The farmer token u3 belongs to hh1. testNow is 30 November 2026.
func healthFixture(t *testing.T) (*Server, *fakeStore, *fakeCore) {
	t.Helper()
	server, store, core := newTestServer(t)
	ctx := context.Background()
	_ = store.SaveCanal(ctx, "ST", CanalRoute{Code: "K1", Name: "Kênh 1", IntakeStatus: IntakeOpen})
	_ = store.SaveCanal(ctx, "ST", CanalRoute{Code: "K2", Name: "Kênh 2", IntakeStatus: IntakeOpen})
	_ = store.SavePond(ctx, "ST", Pond{Code: "A1", Name: "Ao 1", CanalCode: "K1", HouseholdID: "hh1", HouseholdUserID: "kc1"})
	_ = store.SavePond(ctx, "ST", Pond{Code: "A2", Name: "Ao 2", CanalCode: "K1", HouseholdID: "hh2", HouseholdUserID: "kc2"})
	_ = store.SavePond(ctx, "ST", Pond{Code: "B1", Name: "Ao 3", CanalCode: "K2", HouseholdID: "hh3", HouseholdUserID: "kc3"})
	_ = store.SaveDrug(ctx, "ST", Drug{Code: "D1", Name: "Thuốc A", WithdrawalDays: 5, Approved: true})
	_ = store.SaveDrug(ctx, "ST", Drug{Code: "D2", Name: "Thuốc chưa duyệt", WithdrawalDays: 3})
	core.households = []Household{{ID: "hh1", Name: "Hộ Ba", KeycloakUserID: "u3"}} // what the farmer's token reads
	core.fileStates = map[string]string{}
	return server, store, core
}

func eventForm(pond, kind, drug, on string) url.Values {
	return url.Values{"pond_code": {pond}, "kind": {kind}, "drug_code": {drug}, "event_on": {on}, "dose": {"2 kg"}}
}

func TestDrugLineSetsTheWithdrawalAndTheRedLockRefusesTheLot(t *testing.T) {
	server, store, _ := healthFixture(t)
	mustStatus(t, do(server, "POST", "/pond-log", officerST, eventForm("A1", EventDrug, "D1", "2026-11-28")), 303)
	p := store.ponds["ST"]["A1"]
	if p.WithdrawalUntil == nil || !p.WithdrawalUntil.Equal(day(2026, 12, 3)) {
		t.Fatalf("withdrawal_until = %v, want 3 Dec (28 Nov + 5 days)", p.WithdrawalUntil)
	}
	if e := store.events["ST"][0]; e.WithdrawalDays != 5 || !e.OnBehalf || e.RecordedBySub != "u2" {
		t.Errorf("event = %+v", e)
	}
	rec := do(server, "POST", "/harvests", managerST, url.Values{"pond_code": {"A1"}, "harvested_on": {"2026-11-30"}, "weight_kg": {"500"}, "size_per_kg": {"50"}})
	mustStatus(t, rec, 409)
	contains(t, rec, "Khoá đỏ", "03/12/2026")
	if len(store.harvests["ST"]) != 0 {
		t.Fatal("a lot was closed inside the withdrawal")
	}
	// Another pond is not locked.
	mustStatus(t, do(server, "POST", "/harvests", managerST, url.Values{"pond_code": {"A2"}, "harvested_on": {"2026-11-30"}, "weight_kg": {"500"}, "size_per_kg": {"50"}}), 303)
}

func TestAHarvestCannotBeDatedBackIntoTheWithdrawal(t *testing.T) {
	server, store, _ := healthFixture(t)
	until := day(2026, 11, 28) // over by today (30 Nov)
	p := store.ponds["ST"]["A1"]
	p.WithdrawalUntil = &until
	store.ponds["ST"]["A1"] = p
	form := func(on string) url.Values {
		return url.Values{"pond_code": {"A1"}, "harvested_on": {on}, "weight_kg": {"500"}, "size_per_kg": {"50"}}
	}
	rec := do(server, "POST", "/harvests", managerST, form("2026-11-28"))
	mustStatus(t, rec, 409)
	contains(t, rec, "Khoá đỏ", "28/11/2026")
	if len(store.harvests["ST"]) != 0 {
		t.Fatal("a harvest was dated back into the withdrawal")
	}
	mustStatus(t, do(server, "POST", "/harvests", managerST, form("2026-11-29")), 303)
}

func TestCorrectingTheDrugLineLiftsTheWithdrawal(t *testing.T) {
	server, store, _ := healthFixture(t)
	mustStatus(t, do(server, "POST", "/pond-log", officerST, eventForm("A1", EventDrug, "D1", "2026-11-28")), 303)
	wrong := store.events["ST"][0].ID
	// The form of the correction is prefilled from the link.
	rec := do(server, "GET", "/pond-log?corrects="+wrong, officerST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Đính chính dòng", `name="corrects" value="`+wrong+`"`)
	fix := eventForm("B1", EventOther, "", "2026-11-28") // the pond of a correction is the pond of the line
	fix.Set("corrects", wrong)
	fix.Set("note", "Ghi nhầm, không dùng thuốc")
	mustStatus(t, do(server, "POST", "/pond-log", officerST, fix), 303)
	if p := store.ponds["ST"]["A1"]; p.WithdrawalUntil != nil {
		t.Errorf("withdrawal_until = %v after the drug line was corrected", p.WithdrawalUntil)
	}
	if store.events["ST"][1].PondCode != "A1" {
		t.Error("the correction moved to another pond")
	}
	mustStatus(t, do(server, "POST", "/pond-log", officerST, fix), 409) // a line is corrected once
}

func TestPondLogRefusesUnapprovedDrugsAndBadLines(t *testing.T) {
	server, store, _ := healthFixture(t)
	for i, form := range []url.Values{
		eventForm("A1", EventDrug, "D2", "2026-11-28"), // not approved
		eventForm("A1", EventDrug, "", "2026-11-28"),   // no drug
		eventForm("A1", "BURN", "", "2026-11-28"),      // no such kind
		eventForm("A1", EventLime, "", "2026-12-01"),   // in the future
		eventForm("A1", EventLime, "", "2026-11-20"),   // more than a week back
		eventForm("Z9", EventLime, "", "2026-11-28"),   // no such pond
	} {
		if rec := do(server, "POST", "/pond-log", managerST, form); rec.Code != 422 {
			t.Errorf("case %d: status %d, want 422", i, rec.Code)
		}
	}
	if len(store.events["ST"]) != 0 {
		t.Errorf("events = %+v", store.events["ST"])
	}
}

func TestFarmerWritesOnlyForTheirOwnPond(t *testing.T) {
	server, store, _ := healthFixture(t)
	mustStatus(t, do(server, "POST", "/pond-log", farmerST, eventForm("A1", EventLime, "", "2026-11-29")), 303)
	if e := store.events["ST"][0]; e.OnBehalf || e.RecordedBySub != "u3" {
		t.Errorf("the farmer's own line is marked on behalf: %+v", e)
	}
	mustStatus(t, do(server, "POST", "/pond-log", farmerST, eventForm("A2", EventLime, "", "2026-11-29")), 403)
	// The farmer's log and form show only A1.
	rec := do(server, "GET", "/pond-log", farmerST, nil)
	contains(t, rec, `value="A1"`)
	lacks(t, rec, `value="A2"`, `value="B1"`)
}

func TestBiosecurityGateKeepsTheWaterOfASickPond(t *testing.T) {
	server, store, core := healthFixture(t)
	rec := reportIncident(server, officerST, "A1", "Tôm nổi đầu, gan nhạt", nil)
	mustStatus(t, rec, 303)
	if !store.ponds["ST"]["A1"].DiseaseLock {
		t.Fatal("the pond is not locked")
	}
	rec = do(server, "POST", "/pond-log", officerST, eventForm("A1", EventWaterOut, "", "2026-11-30"))
	mustStatus(t, rec, 409)
	contains(t, rec, "không được xả nước")
	// Taking water in and other work stay possible.
	mustStatus(t, do(server, "POST", "/pond-log", officerST, eventForm("A1", EventLime, "", "2026-11-30")), 303)
	id := store.incid["ST"][0].ID
	mustStatus(t, do(server, "POST", "/incidents/"+id+"/close", farmerST, url.Values{}), 403)
	mustStatus(t, do(server, "POST", "/incidents/"+id+"/close", managerST, url.Values{}), 303)
	if store.ponds["ST"]["A1"].DiseaseLock {
		t.Error("the pond is still locked after its only report was closed")
	}
	mustStatus(t, do(server, "POST", "/pond-log", officerST, eventForm("A1", EventWaterOut, "", "2026-11-30")), 303)
	_ = core
}

func TestWaterInIsRefusedOnABlockedCanal(t *testing.T) {
	server, store, _ := healthFixture(t)
	c := store.canals["ST"]["K2"]
	c.IntakeStatus = IntakeBlocked
	store.canals["ST"]["K2"] = c
	mustStatus(t, do(server, "POST", "/pond-log", officerST, eventForm("B1", EventWaterIn, "", "2026-11-30")), 409)
	mustStatus(t, do(server, "POST", "/pond-log", officerST, eventForm("A1", EventWaterIn, "", "2026-11-30")), 303)
}

func reportIncident(server *Server, token, pond, symptoms string, photos [][]byte) *httptest.ResponseRecorder {
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	_ = form.WriteField("pond_code", pond)
	_ = form.WriteField("symptoms", symptoms)
	_ = form.WriteField("suspected", "Hoại tử gan tụy")
	for i, p := range photos {
		part, _ := form.CreateFormFile("photos", "anh"+string(rune('1'+i))+".jpg")
		_, _ = part.Write(p)
	}
	_ = form.Close()
	return doBody(server, "POST", "/incidents", token, form.FormDataContentType(), body.String())
}

func TestIncidentWarnsTheOfficeByNameAndTheCanalWithoutIt(t *testing.T) {
	server, store, core := healthFixture(t)
	// The farmer of A1 reports: the token reads only hh1, the neighbours come from the accounts copied onto the ponds.
	mustStatus(t, reportIncident(server, farmerST, "A1", "Tôm chết rải rác", [][]byte{jpegBytes, jpegBytes}), 303)
	if len(core.uploads) != 2 || len(store.incid["ST"][0].PhotoKeys) != 2 {
		t.Fatalf("photos: %d uploads, %+v", len(core.uploads), store.incid["ST"][0])
	}
	if len(core.notified) != 2 {
		t.Fatalf("notices = %+v", core.notified)
	}
	office, canal := core.notified[0].n, core.notified[1].n
	if strings.Join(office.Roles, ",") != "manager,officer" || !strings.Contains(office.Title, "A1") {
		t.Errorf("office notice = %+v", office)
	}
	if strings.Join(canal.Users, ",") != "kc2" { // A2 on the same canal; not A1's own household, not B1 on K2
		t.Errorf("canal notice goes to %v", canal.Users)
	}
	for _, text := range []string{canal.Title, canal.Body} {
		if strings.Contains(text, "A1") || strings.Contains(text, "Ao 1") || strings.Contains(text, "Hộ Ba") {
			t.Errorf("the canal warning names the pond or the household: %q", text)
		}
	}
}

func TestFarmerSeesOnlyTheReportsOfTheirOwnPonds(t *testing.T) {
	server, store, _ := healthFixture(t)
	mustStatus(t, reportIncident(server, officerST, "A2", "Dấu hiệu ở ao hàng xóm", nil), 303)
	mustStatus(t, reportIncident(server, farmerST, "A1", "Dấu hiệu ở ao nhà", nil), 303)
	rec := do(server, "GET", "/incidents", farmerST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Dấu hiệu ở ao nhà")
	lacks(t, rec, "Dấu hiệu ở ao hàng xóm", "Đóng báo bệnh")
	mustStatus(t, reportIncident(server, farmerST, "A2", "Báo hộ", nil), 403)
	id := store.incid["ST"][0].ID // A2's report
	store.incid["ST"][0].PhotoKeys = []string{"apps/shrimp-farm/ST/x/a.jpg"}
	mustStatus(t, do(server, "GET", "/incidents/"+id+"/photos/1", farmerST, nil), 403)
}

func TestIncidentPhotoIsStreamedAsAnAttachment(t *testing.T) {
	server, store, core := healthFixture(t)
	mustStatus(t, reportIncident(server, officerST, "A1", "Tôm nổi đầu", nil), 303)
	id := store.incid["ST"][0].ID
	store.incid["ST"][0].PhotoKeys = []string{"apps/shrimp-farm/ST/x/ao-a1.jpg"}
	core.fileContent, core.fileType = jpegBytes, "image/jpeg"
	rec := do(server, "GET", "/incidents/"+id+"/photos/1", officerST, nil)
	mustStatus(t, rec, 200)
	if rec.Header().Get("Location") != "" || rec.Header().Get("Content-Disposition") != `attachment; filename="ao-a1.jpg"` ||
		!bytes.Equal(rec.Body.Bytes(), jpegBytes) {
		t.Errorf("headers = %v", rec.Header())
	}
	core.failDownload = &CoreError{Status: 409, Code: "FILE_NOT_CLEAN"}
	mustStatus(t, do(server, "GET", "/incidents/"+id+"/photos/1", officerST, nil), 409)
	core.failDownload = errNoCore
	mustStatus(t, do(server, "GET", "/incidents/"+id+"/photos/1", officerST, nil), 502)
	mustStatus(t, do(server, "GET", "/incidents/"+id+"/photos/2", officerST, nil), 404)
}

func TestAttachmentNameKeepsOnlyPlainCharacters(t *testing.T) {
	for in, want := range map[string]string{
		"giay-kiem-dich.pdf": "giay-kiem-dich.pdf",
		"a\"b\r\nc.jpg":      "a_b__c.jpg",
		"ảnh ao.jpg":         "_nh_ao.jpg",
		"..":                 "tep",
		"":                   "tep",
	} {
		if got := attachmentName(in); got != want {
			t.Errorf("attachmentName(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestIncidentRefusesBadPhotosBeforeAnyUpload(t *testing.T) {
	server, store, core := healthFixture(t)
	mustStatus(t, reportIncident(server, officerST, "A1", "x", [][]byte{[]byte("%PDF-1.7 not a photo")}), 422)
	mustStatus(t, reportIncident(server, officerST, "A1", "x", [][]byte{jpegBytes, jpegBytes, jpegBytes, jpegBytes}), 422)
	mustStatus(t, reportIncident(server, officerST, "A1", "", nil), 422)
	if len(core.uploads) != 0 || len(store.incid["ST"]) != 0 {
		t.Errorf("%d uploads, %d reports", len(core.uploads), len(store.incid["ST"]))
	}
	core.failUpload = errNoCore
	mustStatus(t, reportIncident(server, officerST, "A1", "x", [][]byte{jpegBytes}), 502)
	if len(store.incid["ST"]) != 0 || store.ponds["ST"]["A1"].DiseaseLock {
		t.Error("a report was kept although its photo did not reach the core")
	}
}

func TestIncidentIsKeptWhenTheNoticeFails(t *testing.T) {
	server, store, core := healthFixture(t)
	core.failNotify = errNoCore
	rec := reportIncident(server, officerST, "A1", "Tôm bỏ ăn", nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "chưa gửi được thông báo")
	if len(store.incid["ST"]) != 1 || !store.ponds["ST"]["A1"].DiseaseLock {
		t.Error("the report or the lock was lost because a notice failed")
	}
}

func TestAdvisorySetsTheCanalAndTellsItsHouseholds(t *testing.T) {
	server, store, core := healthFixture(t)
	form := url.Values{"canal_code": {"K1"}, "intake_status": {IntakeAdvisory}, "message": {"Độ mặn đầu kênh 28‰, lấy nước qua ao lắng"}, "source": {"Chi cục Thủy sản"}}
	mustStatus(t, do(server, "POST", "/advisories", officerST, form), 303)
	if store.canals["ST"]["K1"].IntakeStatus != IntakeAdvisory || len(store.advis["ST"]) != 1 {
		t.Errorf("canal = %+v, advisories = %+v", store.canals["ST"]["K1"], store.advis["ST"])
	}
	if len(core.notified) != 1 || strings.Join(core.notified[0].n.Users, ",") != "kc1,kc2" {
		t.Errorf("notices = %+v", core.notified)
	}
	contains(t, do(server, "GET", "/canals", officerST, nil), "Độ mặn đầu kênh 28‰", "Chi cục Thủy sản")
	mustStatus(t, do(server, "POST", "/advisories", farmerST, form), 403)
	form.Set("canal_code", "K9")
	mustStatus(t, do(server, "POST", "/advisories", officerST, form), 422)
}

func TestOnlyTheManagerApprovesADrug(t *testing.T) {
	server, store, _ := healthFixture(t)
	form := url.Values{"code": {"D3"}, "name": {"Thuốc mới"}, "withdrawal_days": {"7"}, "approved": {"on"}}
	mustStatus(t, do(server, "POST", "/drugs", officerST, form), 303)
	if store.drugs["ST"]["D3"].Approved {
		t.Error("an officer approved a drug")
	}
	mustStatus(t, do(server, "POST", "/drugs", managerST, form), 303)
	if d := store.drugs["ST"]["D3"]; !d.Approved || d.WithdrawalDays != 7 {
		t.Errorf("D3 = %+v", d)
	}
	for _, days := range []string{"-1", "366", "x"} {
		form.Set("withdrawal_days", days)
		mustStatus(t, do(server, "POST", "/drugs", managerST, form), 422)
	}
	mustStatus(t, do(server, "GET", "/drugs", farmerST, nil), 403)
}

func TestPondFormCopiesTheHouseholdAccount(t *testing.T) {
	server, store, core := newTestServer(t)
	core.households = []Household{{ID: "hh1", Name: "Hộ A", KeycloakUserID: "kc1"}}
	mustStatus(t, do(server, "POST", "/ponds", managerST, factsForm("A1", map[string]string{"household_id": "hh1"})), 303)
	if p := store.ponds["ST"]["A1"]; p.HouseholdUserID != "kc1" {
		t.Errorf("pond = %+v", p)
	}
	mustStatus(t, do(server, "POST", "/ponds", managerST, factsForm("A1", map[string]string{"household_id": ""})), 303)
	if p := store.ponds["ST"]["A1"]; p.HouseholdUserID != "" || p.HouseholdID != "" {
		t.Errorf("clearing the household kept its account: %+v", p)
	}
}
