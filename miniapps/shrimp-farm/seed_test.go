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

// The first bytes of a JPEG, enough for http.DetectContentType.
var jpegBytes = append([]byte{0xff, 0xd8, 0xff, 0xe0, 0, 16, 'J', 'F', 'I', 'F', 0}, bytes.Repeat([]byte{1}, 64)...)

// seedFixture: approved hatchery H1, unapproved H2, ponds A1 (K1) and B1, one PLANNED plan of A1.
func seedFixture(t *testing.T) (*Server, *fakeStore, *fakeCore) {
	t.Helper()
	server, store, core := twoPondsOnOneCanal(t)
	ctx := context.Background()
	_ = store.SaveHatchery(ctx, "ST", Hatchery{Code: "H1", Name: "Trại Bạc Liêu", Approved: true})
	_ = store.SaveHatchery(ctx, "ST", Hatchery{Code: "H2", Name: "Trại chưa duyệt"})
	_, _, _ = store.CreatePlan(ctx, "ST", CropPlan{PondCode: "A1", SeasonCode: "2027-V1", IntakeFrom: day(2026, 12, 1), IntakeTo: day(2026, 12, 3), StockOn: day(2026, 12, 5), SeedQuantity: 100})
	core.fileStates = map[string]string{}
	return server, store, core
}

// upload posts the certificate form as multipart, like the browser.
func upload(server *Server, token string, fields map[string]string, filename string, content []byte) *httptest.ResponseRecorder {
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	for k, v := range fields {
		_ = form.WriteField(k, v)
	}
	if content != nil {
		part, _ := form.CreateFormFile("file", filename)
		_, _ = part.Write(content)
	}
	_ = form.Close()
	return doBody(server, "POST", "/certificates", token, form.FormDataContentType(), body.String())
}

func certFields(hatchery string) map[string]string {
	return map[string]string{"hatchery_code": hatchery, "cert_no": "KD 123/2026", "issued_on": "2026-11-28"}
}

func TestCertificateIsUploadedToTheCoreAsTheUser(t *testing.T) {
	server, store, core := seedFixture(t)
	rec := upload(server, officerST, certFields("H1"), "anh giay.JPG", jpegBytes)
	mustStatus(t, rec, 303)
	if len(core.uploads) != 1 {
		t.Fatalf("uploads = %d", len(core.uploads))
	}
	up := core.uploads[0]
	if up.who.Authorization != officerST || up.contentType != "image/jpeg" || up.filename != "kiem-dich-H1.jpg" || !bytes.Equal(up.content, jpegBytes) {
		t.Errorf("upload = %+v", up)
	}
	certs := store.certs["ST"]
	if len(certs) != 1 || certs[0].FileKey != up.key || certs[0].CertNo != "KD 123/2026" || certs[0].UploadedBySub != "u2" {
		t.Errorf("certs = %+v", certs)
	}
	rec = do(server, "GET", "/certificates", officerST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "KD 123/2026", "Trại Bạc Liêu", "Đang quét")
	lacks(t, rec, "Mở tệp") // only a clean file can be opened
	core.fileStates[up.key] = "clean"
	contains(t, do(server, "GET", "/certificates", officerST, nil), "Sạch", "Mở tệp")
}

func TestCertificateUploadRefusesBadFilesAndUnapprovedHatcheries(t *testing.T) {
	server, store, core := seedFixture(t)
	cases := []struct {
		fields  map[string]string
		content []byte
	}{
		{certFields("H2"), jpegBytes},                   // not approved
		{certFields("H9"), jpegBytes},                   // unknown
		{certFields("H1"), []byte("MZ\x90\x00 an exe")}, // not an image or a PDF, whatever its name
		{certFields("H1"), nil},                         // no file
		{map[string]string{"hatchery_code": "H1", "cert_no": "<script>", "issued_on": "2026-11-28"}, jpegBytes},
		{map[string]string{"hatchery_code": "H1", "cert_no": "KD1", "issued_on": "2026-12-01"}, jpegBytes}, // in the future
	}
	for i, tc := range cases {
		if rec := upload(server, managerST, tc.fields, "a.jpg", tc.content); rec.Code != 422 {
			t.Errorf("case %d: status %d, want 422", i, rec.Code)
		}
	}
	if len(core.uploads) != 0 || len(store.certs["ST"]) != 0 {
		t.Errorf("a bad certificate went out: %d uploads, %d certs", len(core.uploads), len(store.certs["ST"]))
	}
	big := append(append([]byte{}, jpegBytes...), bytes.Repeat([]byte{0}, maxCertFileBytes)...)
	if rec := upload(server, managerST, certFields("H1"), "big.jpg", big); rec.Code != 422 && rec.Code != 413 {
		t.Errorf("a file over 10 MB: status %d", rec.Code)
	}
	if len(core.uploads) != 0 {
		t.Error("a file over 10 MB went to the core")
	}
}

func TestCertificateIsNotKeptWhenTheCoreRefusesTheFile(t *testing.T) {
	server, store, core := seedFixture(t)
	core.failUpload = errNoCore
	mustStatus(t, upload(server, managerST, certFields("H1"), "a.jpg", jpegBytes), 502)
	if len(store.certs["ST"]) != 0 {
		t.Error("a certificate without a stored file was kept")
	}
}

func TestOnlyACleanCertificateFileCanBeOpened(t *testing.T) {
	server, store, core := seedFixture(t)
	id, _ := store.AddCert(context.Background(), "ST", QuarantineCert{HatcheryCode: "H1", CertNo: "KD1", FileKey: "apps/shrimp-farm/ST/x/a.jpg"})
	core.fileContent, core.fileType = jpegBytes, "image/jpeg"
	rec := do(server, "GET", "/certificates/"+id+"/file", managerST, nil)
	mustStatus(t, rec, 200) // streamed by the app: the web refuses a redirect out of /apps/shrimp-farm/
	if rec.Header().Get("Location") != "" || !bytes.Equal(rec.Body.Bytes(), jpegBytes) ||
		rec.Header().Get("Content-Type") != "image/jpeg" ||
		rec.Header().Get("Content-Disposition") != `attachment; filename="a.jpg"` ||
		rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("headers = %v", rec.Header())
	}
	core.failDownload = &CoreError{Status: 409, Code: "FILE_NOT_CLEAN"}
	mustStatus(t, do(server, "GET", "/certificates/"+id+"/file", managerST, nil), 409)
	mustStatus(t, do(server, "GET", "/certificates/00000000-0000-0000-0000-000000000999/file", managerST, nil), 404)
	mustStatus(t, do(server, "GET", "/certificates/"+id+"/file", farmerST, nil), 403)
}

// batchForm is a valid batch of A1 from H1 with the given certificate.
func batchForm(certID string) url.Values {
	return url.Values{"pond_code": {"A1"}, "hatchery_code": {"H1"}, "cert_id": {certID}, "stocked_on": {"2026-11-29"},
		"post_count": {"150000"}, "seed_size": {"PL12"}, "spf_verified": {"on"}}
}

func addCleanCert(store *fakeStore, core *fakeCore, hatchery, state string) string {
	key := "apps/shrimp-farm/ST/k-" + hatchery + "-" + state + "/a.jpg"
	id, _ := store.AddCert(context.Background(), "ST", QuarantineCert{HatcheryCode: hatchery, CertNo: "KD-" + state, FileKey: key})
	core.fileStates[key] = state
	return id
}

func TestSeedGateSavesABatchOnlyWithACleanCertificate(t *testing.T) {
	server, store, core := seedFixture(t)
	pending := addCleanCert(store, core, "H1", "pending")
	rec := do(server, "POST", "/seed-batches", officerST, batchForm(pending))
	mustStatus(t, rec, 422)
	contains(t, rec, "đang được quét virus")
	quarantined := addCleanCert(store, core, "H1", "quarantined")
	rec = do(server, "POST", "/seed-batches", officerST, batchForm(quarantined))
	mustStatus(t, rec, 422)
	contains(t, rec, "bị cách ly")
	if len(store.batches["ST"]) != 0 {
		t.Fatal("a batch passed the gate without a clean certificate")
	}
	clean := addCleanCert(store, core, "H1", "clean")
	mustStatus(t, do(server, "POST", "/seed-batches", officerST, batchForm(clean)), 303)
	b := store.batches["ST"]
	if len(b) != 1 || b[0].PostCount != 150000 || !b[0].SPFVerified || b[0].SeedSize != "PL12" || b[0].CreatedBySub != "u2" {
		t.Errorf("batches = %+v", b)
	}
}

func TestSeedGateRefusesWhenTheCoreCannotSay(t *testing.T) {
	server, store, core := seedFixture(t)
	clean := addCleanCert(store, core, "H1", "clean")
	core.failFileStatus = errNoCore
	mustStatus(t, do(server, "POST", "/seed-batches", officerST, batchForm(clean)), 502)
	if len(store.batches["ST"]) != 0 {
		t.Error("a batch was saved without asking the scanner")
	}
}

func TestSeedBatchRefusesWrongHatcheryCertificatePondOrPlan(t *testing.T) {
	server, store, core := seedFixture(t)
	clean := addCleanCert(store, core, "H1", "clean")
	otherHatch := addCleanCert(store, core, "H2", "clean")
	planOfA1 := store.plans["ST"][0].ID
	cases := []url.Values{}
	f := batchForm(clean)
	f.Set("hatchery_code", "H2") // not approved
	cases = append(cases, f)
	f = batchForm(otherHatch) // certificate of another hatchery
	cases = append(cases, f)
	cases = append(cases, batchForm("00000000-0000-0000-0000-000000000999")) // no such certificate
	cases = append(cases, batchForm(""))                                     // no certificate at all
	f = batchForm(clean)
	f.Set("pond_code", "Z9")
	cases = append(cases, f)
	f = batchForm(clean)
	f.Set("pond_code", "B1")
	f.Set("plan_id", planOfA1) // the plan of another pond
	cases = append(cases, f)
	f = batchForm(clean)
	f.Set("stocked_on", "2026-12-01") // in the future
	cases = append(cases, f)
	f = batchForm(clean)
	f.Set("post_count", "0")
	cases = append(cases, f)
	for i, form := range cases {
		if rec := do(server, "POST", "/seed-batches", managerST, form); rec.Code != 422 {
			t.Errorf("case %d: status %d, want 422", i, rec.Code)
		}
	}
	if len(store.batches["ST"]) != 0 {
		t.Errorf("batches = %+v", store.batches["ST"])
	}
	f = batchForm(clean)
	f.Set("plan_id", planOfA1)
	mustStatus(t, do(server, "POST", "/seed-batches", managerST, f), 303)
	if store.batches["ST"][0].PlanID != planOfA1 {
		t.Error("the plan was not kept")
	}
}

func TestSurvivalScoresTheHatchery(t *testing.T) {
	server, store, core := seedFixture(t)
	clean := addCleanCert(store, core, "H1", "clean")
	mustStatus(t, do(server, "POST", "/seed-batches", managerST, batchForm(clean)), 303)
	mustStatus(t, do(server, "POST", "/seed-batches", managerST, batchForm(clean)), 303)
	id := store.batches["ST"][0].ID
	for _, bad := range []string{"-1", "100.5", "abc", "NaN"} {
		mustStatus(t, do(server, "POST", "/seed-batches/"+id+"/survival", managerST, url.Values{"survival_pct": {bad}}), 422)
	}
	mustStatus(t, do(server, "POST", "/seed-batches/"+id+"/survival", managerST, url.Values{"survival_pct": {"72,5"}}), 303)
	mustStatus(t, do(server, "POST", "/seed-batches/"+id+"/survival", farmerST, url.Values{"survival_pct": {"10"}}), 403)
	rec := do(server, "GET", "/hatcheries", managerST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Trại Bạc Liêu", "72,5 %", "(1 lô)")
	rec = do(server, "GET", "/seed-batches", farmerST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "150.000", "72,5 %", "Sạch bệnh (SPF)")
	lacks(t, rec, "Nhập lô giống", `name="survival_pct"`)
}

func TestOnlyTheManagerApprovesAHatchery(t *testing.T) {
	server, store, _ := seedFixture(t)
	form := url.Values{"code": {"H3"}, "name": {"Trại mới"}, "approved": {"on"}}
	mustStatus(t, do(server, "POST", "/hatcheries", officerST, form), 303)
	if store.hatch["ST"]["H3"].Approved {
		t.Error("an officer approved a hatchery")
	}
	// An officer's edit keeps an approval the manager gave.
	mustStatus(t, do(server, "POST", "/hatcheries", officerST, url.Values{"code": {"H1"}, "name": {"Trại Bạc Liêu 2"}}), 303)
	if h := store.hatch["ST"]["H1"]; !h.Approved || h.Name != "Trại Bạc Liêu 2" {
		t.Errorf("H1 = %+v", h)
	}
	mustStatus(t, do(server, "POST", "/hatcheries", managerST, form), 303)
	if !store.hatch["ST"]["H3"].Approved {
		t.Error("the manager could not approve")
	}
	mustStatus(t, do(server, "GET", "/hatcheries", farmerST, nil), 403)
	if !strings.Contains(do(server, "GET", "/hatcheries", managerST, nil).Body.String(), `name="approved"`) {
		t.Error("the manager's form has no approval box")
	}
}

func TestBatchFormOffersOnlyCleanCertificates(t *testing.T) {
	server, store, core := seedFixture(t)
	addCleanCert(store, core, "H1", "clean")
	addCleanCert(store, core, "H1", "pending")
	addCleanCert(store, core, "H1", "quarantined")
	rec := do(server, "GET", "/seed-batches", managerST, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "KD-clean")
	lacks(t, rec, "KD-pending", "KD-quarantined")
	core.failFileStatus = errNoCore // the core cannot say: everything is offered and the gate decides on save
	contains(t, do(server, "GET", "/seed-batches", managerST, nil), "KD-clean", "KD-pending", "KD-quarantined")
}
