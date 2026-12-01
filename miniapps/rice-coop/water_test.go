// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"bytes"
	"context"
	"net/url"
	"strings"
	"testing"
	"time"
)

var jpegBytes = append([]byte{0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 'J', 'F', 'I', 'F', 0x00}, bytes.Repeat([]byte{1}, 64)...)

func waterForm(plot, day, level string) url.Values {
	return url.Values{"plot_code": {plot}, "measured_on": {day}, "level_cm": {level}}
}

func TestAReadingIsRecordedAndAuditedOnce(t *testing.T) {
	server, store, core := seeded(t)
	mustStatus(t, do(server, "POST", "/water", officer, waterForm("R1", "2026-12-01", "-12")), 303)
	list, _ := store.Readings(context.Background(), "MX", "R1", 14, "2026-12-01")
	if len(list) != 1 || list[0].LevelCm != -12 || list[0].Source != "form" || list[0].RecordedBySub != "o1" || list[0].RecordedByName != "Cán Bộ" || list[0].PhotoKey != "" {
		t.Fatalf("readings = %+v", list)
	}
	if len(core.audits) != 1 || core.audits[0].Op != "AWD_RECORDED" || core.audits[0].Subject != "plot:R1" {
		t.Fatalf("audits = %+v", core.audits)
	}
	d := core.audits[0].Details
	if d["plot_code"] != "R1" || d["measured_on"] != "2026-12-01" || d["level_cm"] != -12 || d["photo_key"] != "" {
		t.Errorf("details = %v", d)
	}
	if _, hasName := d["recorded_by_name"]; hasName {
		t.Error("a person's name went into the audit details")
	}
	if len(core.events) != 0 {
		t.Errorf("a reading emitted an event: %v", core.events)
	}
}

func TestSecondReadingOnTheSameDayIs409AndKeepsTheFirst(t *testing.T) {
	server, store, core := seeded(t)
	mustStatus(t, do(server, "POST", "/water", officer, waterForm("R1", "2026-12-01", "-12")), 303)
	rec := do(server, "POST", "/water", officer, waterForm("R1", "2026-12-01", "3"))
	mustStatus(t, rec, 409)
	contains(t, rec, "Thửa R1 đã có số đo ngày 01/12/2026")
	list, _ := store.Readings(context.Background(), "MX", "R1", 14, "2026-12-01")
	if len(list) != 1 || list[0].LevelCm != -12 || len(core.audits) != 1 {
		t.Errorf("readings = %+v, audits = %d", list, len(core.audits))
	}
	// a second reading with a photo is refused before the photo goes to the core
	rec = doMultipart(server, "/water", officer, map[string]string{"plot_code": "R1", "measured_on": "2026-12-01", "level_cm": "3"}, "ong.jpg", jpegBytes)
	mustStatus(t, rec, 409)
	if len(core.uploads) != 0 {
		t.Errorf("a photo of a refused reading was uploaded: %v", core.uploads)
	}
}

func TestReadingWindowAndRange(t *testing.T) {
	server, _, core := seeded(t)
	mustStatus(t, do(server, "POST", "/water", officer, waterForm("R1", "2026-11-28", "0")), 303) // 3 days back
	rec := do(server, "POST", "/water", officer, waterForm("R2", "2026-11-27", "0"))              // 4 days back
	mustStatus(t, rec, 400)
	contains(t, rec, "Ngày đo phải từ 28/11/2026 đến 01/12/2026.")
	mustStatus(t, do(server, "POST", "/water", officer, waterForm("R2", "2026-12-02", "0")), 400)
	for _, level := range []string{"51", "-51", "abc", "", "1.5"} {
		mustStatus(t, do(server, "POST", "/water", officer, waterForm("R2", "2026-12-01", level)), 400)
	}
	mustStatus(t, do(server, "POST", "/water", officer, waterForm("R2", "2026-12-01", "50")), 303)
	mustStatus(t, do(server, "POST", "/water", officer, waterForm("NOPE", "2026-12-01", "0")), 400)
	if len(core.audits) != 2 {
		t.Errorf("audits = %v", core.ops())
	}
}

func TestAFarmerReadsOnlyOnTheirOwnPlot(t *testing.T) {
	server, store, _ := seeded(t)
	mustStatus(t, do(server, "POST", "/water", farmer1, waterForm("R3", "2026-12-01", "1")), 403) // the plot of farmer-2
	mustStatus(t, do(server, "POST", "/water", farmer1, waterForm("R2", "2026-12-01", "1")), 403) // a plot of nobody
	mustStatus(t, do(server, "POST", "/water", farmer1, waterForm("R1", "2026-12-01", "1")), 303)
	list, _ := store.Readings(context.Background(), "MX", "", 14, "2026-12-01")
	if len(list) != 1 || list[0].PlotCode != "R1" || list[0].RecordedBySub != "farmer-1" {
		t.Errorf("readings = %+v", list)
	}
	rec := do(server, "GET", "/water", farmer1, nil)
	contains(t, rec, `value="R1"`)
	if strings.Contains(rec.Body.String(), `value="R3"`) || strings.Contains(rec.Body.String(), `value="R2"`) {
		t.Error("a farmer is offered a plot that is not theirs")
	}
}

func TestPhotoChecks(t *testing.T) {
	server, _, core := seeded(t)
	fields := func(plot string) map[string]string {
		return map[string]string{"plot_code": plot, "measured_on": "2026-12-01", "level_cm": "-5"}
	}
	// a text file renamed .jpg: the magic bytes are what counts
	rec := doMultipart(server, "/water", officer, fields("R1"), "ong.jpg", []byte("this is plain text, not an image"))
	mustStatus(t, rec, 400)
	contains(t, rec, "JPEG, PNG hoặc WebP")
	// a file of 11 MB
	big := append(append([]byte{}, jpegBytes...), bytes.Repeat([]byte{2}, 11<<20)...)
	rec = doMultipart(server, "/water", officer, fields("R1"), "ong.jpg", big)
	mustStatus(t, rec, 400)
	contains(t, rec, "10 MB")
	// exactly the cap passes the size check
	if len(core.uploads) != 0 {
		t.Fatalf("a bad photo reached the core: %v", core.uploads)
	}
	atCap := append(append([]byte{}, jpegBytes...), bytes.Repeat([]byte{3}, 10<<20-len(jpegBytes))...)
	mustStatus(t, doMultipart(server, "/water", officer, fields("R1"), "ong.jpg", atCap), 303)
	// PNG and WebP are accepted, with the type taken from the bytes, not from the name
	png := append([]byte{0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A}, bytes.Repeat([]byte{4}, 32)...)
	webp := append([]byte("RIFF\x24\x00\x00\x00WEBPVP8 "), bytes.Repeat([]byte{5}, 32)...)
	f2, f3 := fields("R2"), fields("R3")
	mustStatus(t, doMultipart(server, "/water", officer, f2, "x.txt", png), 303)
	mustStatus(t, doMultipart(server, "/water", officer, f3, "x.jpg", webp), 303)
	if len(core.uploads) != 3 || core.uploads[0].ContentType != "image/jpeg" || core.uploads[1].ContentType != "image/png" || core.uploads[2].ContentType != "image/webp" ||
		!strings.HasSuffix(core.uploads[1].Filename, ".png") || strings.Contains(core.uploads[1].Filename, "x.txt") {
		t.Errorf("uploads = %+v", core.uploads)
	}
	// the photo is optional: an empty file part (no photo chosen) is no photo
	if rec := doMultipart(server, "/water", officer, map[string]string{"plot_code": "R1", "measured_on": "2026-11-30", "level_cm": "0"}, "", []byte{}); rec.Code != 303 {
		t.Errorf("an empty photo part: %d %s", rec.Code, rec.Body.String())
	}
}

func TestAReadingIsStoredEvenWhenThePhotoIsNotCleanYetAndThePhotoPageSaysSo(t *testing.T) {
	server, store, core := seeded(t)
	fields := map[string]string{"plot_code": "R1", "measured_on": "2026-12-01", "level_cm": "-5"}
	mustStatus(t, doMultipart(server, "/water", officer, fields, "ong.jpg", jpegBytes), 303)
	list, _ := store.Readings(context.Background(), "MX", "R1", 14, "2026-12-01")
	if len(list) != 1 || list[0].PhotoKey == "" || core.audits[0].Details["photo_key"] != list[0].PhotoKey {
		t.Fatalf("readings = %+v, audits = %+v", list, core.audits)
	}
	id, key := list[0].ID, list[0].PhotoKey
	// pending: "Đang quét", and no download
	rec := do(server, "GET", "/water/"+id+"/photo", farmer2, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Đang quét")
	if rec.Header().Get("Content-Disposition") != "" || bytes.Contains(rec.Body.Bytes(), jpegBytes[:8]) {
		t.Error("a pending photo was served")
	}
	// the list links to the photo page (the scanner state is read there, one reading at a time)
	contains(t, do(server, "GET", "/water", officer, nil), "/photo")
	// quarantined
	f := core.files[key]
	f.Status = "quarantined"
	core.files[key] = f
	rec = do(server, "GET", "/water/"+id+"/photo", officer, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Bị cách ly")
	if rec.Header().Get("Content-Disposition") != "" {
		t.Error("a quarantined photo was served")
	}
	// clean: streamed as an attachment
	f.Status = "clean"
	core.files[key] = f
	rec = do(server, "GET", "/water/"+id+"/photo", officer, nil)
	mustStatus(t, rec, 200)
	if !bytes.Equal(rec.Body.Bytes(), jpegBytes) || rec.Header().Get("Content-Type") != "image/jpeg" || !strings.HasPrefix(rec.Header().Get("Content-Disposition"), "attachment") ||
		rec.Header().Get("X-Content-Type-Options") != "nosniff" || rec.Header().Get("Cache-Control") != "private, no-store" {
		t.Errorf("clean photo answer: %v", rec.Header())
	}
	// a reading with no photo, a bad id, another cooperative
	mustStatus(t, do(server, "POST", "/water", officer, waterForm("R2", "2026-12-01", "0")), 303)
	nophoto, _ := store.Readings(context.Background(), "MX", "R2", 14, "2026-12-01")
	mustStatus(t, do(server, "GET", "/water/"+nophoto[0].ID+"/photo", officer, nil), 404)
	mustStatus(t, do(server, "GET", "/water/not-an-id/photo", officer, nil), 404)
	mustStatus(t, do(server, "GET", "/water/"+id+"/photo", other, nil), 404)
	// the core cannot be asked: the page says so instead of failing
	delete(core.files, key)
	mustStatus(t, do(server, "GET", "/water/"+id+"/photo", officer, nil), 502)
}

func TestPhotoUploadFailureStoresNothing(t *testing.T) {
	server, store, core := seeded(t)
	core.failUpload = errNoCore
	rec := doMultipart(server, "/water", officer, map[string]string{"plot_code": "R1", "measured_on": "2026-12-01", "level_cm": "-5"}, "ong.jpg", jpegBytes)
	mustStatus(t, rec, 502)
	if list, _ := store.Readings(context.Background(), "MX", "", 14, "2026-12-01"); len(list) != 0 || len(core.audits) != 0 {
		t.Errorf("readings = %+v, audits = %d", list, len(core.audits))
	}
}

func TestAuditFailureRollsTheReadingBack(t *testing.T) {
	server, store, core := seeded(t)
	core.failAudit = errNoCore
	rec := do(server, "POST", "/water", officer, waterForm("R1", "2026-12-01", "-5"))
	mustStatus(t, rec, 502)
	contains(t, rec, "Lõi chưa nhận được, chưa ghi; thử lại")
	if list, _ := store.Readings(context.Background(), "MX", "", 14, "2026-12-01"); len(list) != 0 {
		t.Errorf("a reading survived: %+v", list)
	}
	// the day is free again
	core.failAudit = nil
	mustStatus(t, do(server, "POST", "/water", officer, waterForm("R1", "2026-12-01", "-5")), 303)
}

// The hook's core call has its own deadline: a core that does not answer ends in 502, and the request does not wait for the page timeout.
func TestSlowCoreEndsInA502WithinTheHookTimeout(t *testing.T) {
	server, store, core := seeded(t)
	core.slow = true
	saved := coreHookTimeout
	coreHookTimeout = 50 * time.Millisecond
	defer func() { coreHookTimeout = saved }()
	started := time.Now()
	rec := do(server, "POST", "/water", officer, waterForm("R1", "2026-12-01", "-5"))
	mustStatus(t, rec, 502)
	if time.Since(started) > 2*time.Second {
		t.Errorf("the request waited %v", time.Since(started))
	}
	contains(t, rec, "Lõi chưa nhận được, chưa ghi; thử lại")
	if list, _ := store.Readings(context.Background(), "MX", "", 14, "2026-12-01"); len(list) != 0 {
		t.Errorf("a reading survived: %+v", list)
	}
}

func TestReadingsCannotBeChangedOrDeletedThroughTheApp(t *testing.T) {
	server, _, _ := seeded(t)
	mustStatus(t, do(server, "POST", "/water", officer, waterForm("R1", "2026-12-01", "-5")), 303)
	for _, method := range []string{"PUT", "PATCH", "DELETE"} {
		for _, path := range []string{"/water", "/water/00000000-0000-4000-8000-000000000001"} {
			if rec := do(server, method, path, manager, url.Values{}); rec.Code != 405 && rec.Code != 404 {
				t.Errorf("%s %s = %d", method, path, rec.Code)
			}
		}
	}
	mustStatus(t, do(server, "POST", "/water/00000000-0000-4000-8000-000000000001/delete", manager, url.Values{}), 404)
}

// The request that carries a photo is not cut by the short page deadline; the hook still has 2 s.
func TestWaterRequestDeadlineCoversAnUpload(t *testing.T) {
	if waterRequestTimeout < uploadTimeout || coreHookTimeout != 2*time.Second {
		t.Errorf("request %v, upload %v, hook %v", waterRequestTimeout, uploadTimeout, coreHookTimeout)
	}
}

// The files service accepts the app's own key and the cooperative (spec 4.5): the photo calls are made in app mode, so a client
// that is not nextjs-web (dxos-smoke, mobile) works too, and the user's token never goes to the files route.
func TestPhotoCallsAreMadeInAppMode(t *testing.T) {
	server, store, core := seeded(t)
	mustStatus(t, doMultipart(server, "/water", officer, map[string]string{"plot_code": "R1", "measured_on": "2026-12-01", "level_cm": "-5"}, "ong.jpg", jpegBytes), 303)
	list, _ := store.Readings(context.Background(), "MX", "R1", 14, "2026-12-01")
	key := list[0].PhotoKey
	f := core.files[key]
	f.Status = "clean"
	core.files[key] = f
	mustStatus(t, do(server, "GET", "/water/"+list[0].ID+"/photo", officer, nil), 200)
	if len(core.fileCallers) != 3 { // upload, status, content
		t.Fatalf("file calls = %v", core.fileCallers)
	}
	for _, who := range core.fileCallers {
		if who.Authorization != "" || who.Htx != "MX" {
			t.Errorf("a file call was made as %+v", who)
		}
	}
}

// A refusal of the core (too big, wrong type, not allowed) never gets better by waiting: the page says so and offers a reading without the photo.
func TestACoreRefusalOfThePhotoIsNotAskedToRetry(t *testing.T) {
	server, store, core := seeded(t)
	core.failUpload = &CoreError{Status: 413, Code: "FILE_TOO_LARGE"}
	rec := doMultipart(server, "/water", officer, map[string]string{"plot_code": "R1", "measured_on": "2026-12-01", "level_cm": "-5"}, "ong.jpg", jpegBytes)
	mustStatus(t, rec, 422)
	contains(t, rec, "không kèm ảnh")
	if strings.Contains(rec.Body.String(), "Thử lại sau") {
		t.Error("a refusal was told to retry")
	}
	if list, _ := store.Readings(context.Background(), "MX", "", 14, "2026-12-01"); len(list) != 0 {
		t.Errorf("readings = %+v", list)
	}
	// the photo page too: a refusal is not "try later"
	core.failUpload = nil
	mustStatus(t, doMultipart(server, "/water", officer, map[string]string{"plot_code": "R1", "measured_on": "2026-12-01", "level_cm": "-5"}, "ong.jpg", jpegBytes), 303)
	list, _ := store.Readings(context.Background(), "MX", "R1", 14, "2026-12-01")
	core.failFiles = &CoreError{Status: 403, Code: "FORBIDDEN"}
	rec = do(server, "GET", "/water/"+list[0].ID+"/photo", officer, nil)
	mustStatus(t, rec, 404)
	if strings.Contains(rec.Body.String(), "thử lại sau") {
		t.Error("a refused photo page was told to retry")
	}
}
