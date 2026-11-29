// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestEditableOnTheDayItWasWrittenInVietnamTime(t *testing.T) {
	// 23:59:59 on 30 November in Vietnam is 16:59:59 UTC.
	written := time.Date(2026, 11, 30, 16, 59, 59, 0, time.UTC)
	cases := []struct {
		name string
		now  time.Time
		want bool
	}{
		{"the same moment", written, true},
		{"one second before Vietnam midnight", written, true},
		{"Vietnam midnight", time.Date(2026, 11, 30, 17, 0, 0, 0, time.UTC), false}, // 00:00 on 1 December
		{"the next afternoon", time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC), false},
		{"a week later", written.AddDate(0, 0, 7), false},
		{"00:30 the same Vietnam day, still 29 Nov in UTC", time.Date(2026, 11, 29, 17, 30, 0, 0, time.UTC), true},
	}
	for _, c := range cases {
		if got := EditableToday(written, c.now); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
	// 01:00 on 1 December in Vietnam is still 30 November in UTC; both lines are on the same Vietnam day.
	early := time.Date(2026, 11, 30, 18, 0, 0, 0, time.UTC)
	if !EditableToday(early, early.Add(time.Hour)) {
		t.Error("two moments of one Vietnam day must be editable")
	}
}

func seedFeeding(store *fakeStore, htx, id string, createdAt time.Time, sub string) {
	store.ponds[htx] = map[string]Pond{"A1": {Code: "A1", Name: "Ao 1", Active: true}}
	store.feedings[htx] = append(store.feedings[htx], Feeding{ID: id, PondCode: "A1", FedOn: day(2026, 11, 30), Feed: "Cám 3 mm", AmountKg: 12,
		RecordedBySub: sub, RecordedByName: "Nguyen Van A", CreatedAt: createdAt})
}

const feedingID = "00000000-0000-0000-0000-00000000000a"

func TestWriteFeedingEntry(t *testing.T) {
	server, store, _ := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Name: "Ao 1", Active: true}}
	form := url.Values{"pond_code": {"A1"}, "fed_on": {"2026-11-30"}, "feed": {"Cám 3 mm"}, "amount_kg": {"12.5"}, "htx_code": {"TC"}}
	farmer := userToken("f1", "Nguyen Van A", "ST", "farmer")
	mustStatus(t, do(server, "POST", "/feedings", farmer, form), 303)
	got := store.feedings["ST"]
	if len(got) != 1 || got[0].AmountKg != 12.5 || got[0].RecordedBySub != "f1" || got[0].RecordedByName != "Nguyen Van A" || !got[0].CreatedAt.Equal(testNow) {
		t.Errorf("feedings = %+v", got)
	}
	if len(store.feedings["TC"]) != 0 {
		t.Error("the form chose the cooperative")
	}
}

func TestFeedingInputIsValidated(t *testing.T) {
	server, store, _ := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Name: "Ao 1", Active: true}, "OLD": {Code: "OLD", Active: false}}
	store.ponds["TC"] = map[string]Pond{"T1": {Code: "T1", Active: true}}
	ok := url.Values{"pond_code": {"A1"}, "fed_on": {"2026-11-30"}, "feed": {"Cám"}, "amount_kg": {"5"}}
	with := func(k, v string) url.Values {
		form := url.Values{}
		for key, vals := range ok {
			form[key] = vals
		}
		form.Set(k, v)
		return form
	}
	bad := map[string]url.Values{
		"pond of another cooperative": with("pond_code", "T1"),
		"stopped pond":                with("pond_code", "OLD"),
		"invalid pond code":           with("pond_code", "a/b"),
		"future date":                 with("fed_on", "2026-12-01"),
		"not a date":                  with("fed_on", "30/11/2026"),
		"empty feed":                  with("feed", " "),
		"feed too long":               with("feed", strings.Repeat("x", 81)),
		"zero amount":                 with("amount_kg", "0"),
		"negative amount":             with("amount_kg", "-1"),
		"absurd amount":               with("amount_kg", "100001"),
		"not a number":                with("amount_kg", "NaN"),
	}
	for name, form := range bad {
		mustStatus(t, do(server, "POST", "/feedings", userToken("f1", "A", "ST", "farmer"), form), 422)
		if len(store.feedings["ST"]) != 0 {
			t.Fatalf("%s: a line was written", name)
		}
	}
}

func TestEditOnTheSameDay(t *testing.T) {
	server, store, _ := newTestServer(t)
	seedFeeding(store, "ST", feedingID, testNow.Add(-2*time.Hour), "f1")
	form := url.Values{"fed_on": {"2026-11-30"}, "feed": {"Cám 4 mm"}, "amount_kg": {"15"}}
	mustStatus(t, do(server, "POST", "/feedings/"+feedingID, userToken("f1", "A", "ST", "farmer"), form), 303)
	if got := store.feedings["ST"][0]; got.Feed != "Cám 4 mm" || got.AmountKg != 15 {
		t.Errorf("feeding = %+v", got)
	}
}

func TestEditAfterTheDayIsRefusedAndACorrectionIsAdded(t *testing.T) {
	server, store, _ := newTestServer(t)
	seedFeeding(store, "ST", feedingID, testNow.Add(-30*time.Hour), "f1") // written yesterday
	farmer := userToken("f1", "A", "ST", "farmer")
	form := url.Values{"fed_on": {"2026-11-30"}, "feed": {"Cám 4 mm"}, "amount_kg": {"15"}}
	mustStatus(t, do(server, "POST", "/feedings/"+feedingID, farmer, form), 409)
	if store.feedings["ST"][0].AmountKg != 12 {
		t.Error("the old line was changed")
	}
	correction := url.Values{"pond_code": {"A1"}, "fed_on": {"2026-11-30"}, "feed": {"Cám 3 mm"}, "amount_kg": {"10"}, "corrects": {feedingID}, "note": {"Cân lại"}}
	mustStatus(t, do(server, "POST", "/feedings", farmer, correction), 303)
	if len(store.feedings["ST"]) != 2 || store.feedings["ST"][1].CorrectsID != feedingID || store.feedings["ST"][1].Note != "Cân lại" {
		t.Errorf("feedings = %+v", store.feedings["ST"])
	}
	rec := do(server, "GET", "/feedings", farmer, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Đã đính chính", "Đính chính cho dòng")
}

func TestCorrectionMustNameALineOfTheSameCooperative(t *testing.T) {
	server, store, _ := newTestServer(t)
	seedFeeding(store, "TC", feedingID, testNow.Add(-30*time.Hour), "x")
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	form := url.Values{"pond_code": {"A1"}, "fed_on": {"2026-11-30"}, "feed": {"Cám"}, "amount_kg": {"1"}, "corrects": {feedingID}}
	mustStatus(t, do(server, "POST", "/feedings", managerST, form), 404)
	form.Set("corrects", "not-a-uuid")
	mustStatus(t, do(server, "POST", "/feedings", managerST, form), 404)
	if len(store.feedings["ST"]) != 0 {
		t.Error("a correction of a foreign line was written")
	}
}

func TestFarmerEditsOnlyOwnLines(t *testing.T) {
	server, store, _ := newTestServer(t)
	seedFeeding(store, "ST", feedingID, testNow.Add(-time.Hour), "f1")
	form := url.Values{"fed_on": {"2026-11-30"}, "feed": {"Cám"}, "amount_kg": {"1"}}
	mustStatus(t, do(server, "POST", "/feedings/"+feedingID, userToken("f2", "B", "ST", "farmer"), form), 403)
	mustStatus(t, do(server, "POST", "/feedings/"+feedingID, userToken("m1", "M", "ST", "manager"), form), 303)
	// A line of another cooperative is not found, whoever asks.
	mustStatus(t, do(server, "POST", "/feedings/"+feedingID, userToken("m9", "M", "TC", "manager"), form), 404)
}

func TestFeedingPageEscapesValues(t *testing.T) {
	server, store, _ := newTestServer(t)
	seedFeeding(store, "ST", feedingID, testNow, "f1")
	store.feedings["ST"][0].Feed = "<script>alert(1)</script>"
	rec := do(server, "GET", "/feedings", managerST, nil)
	lacks(t, rec, "<script>alert")
	contains(t, rec, "&lt;script&gt;")
}

func TestALineIsCorrectedOnlyOnce(t *testing.T) {
	server, store, _ := newTestServer(t)
	seedFeeding(store, "ST", feedingID, testNow.Add(-30*time.Hour), "f1")
	correction := func(note string) url.Values {
		return url.Values{"pond_code": {"A1"}, "fed_on": {"2026-11-30"}, "feed": {"Cám"}, "amount_kg": {"10"}, "corrects": {feedingID}, "note": {note}}
	}
	mustStatus(t, do(server, "POST", "/feedings", managerST, correction("lần một")), 303)
	rec := do(server, "POST", "/feedings", managerST, correction("lần hai"))
	mustStatus(t, rec, 409)
	contains(t, rec, "đã được đính chính rồi")
	corrections := 0
	for _, line := range store.feedings["ST"] {
		if line.CorrectsID == feedingID {
			corrections++
		}
	}
	if corrections != 1 || len(store.feedings["ST"]) != 2 {
		t.Errorf("corrections of the line = %d, lines = %d, want exactly one correction", corrections, len(store.feedings["ST"]))
	}
	// The line page offers no second correction, and the correction itself can still be corrected.
	page := do(server, "GET", "/feedings/"+feedingID, managerST, nil)
	mustStatus(t, page, 200)
	contains(t, page, "đã được đính chính rồi")
	lacks(t, page, "Thêm dòng đính chính")
	latest := store.feedings["ST"][1].ID
	again := correction("sửa dòng đính chính")
	again.Set("corrects", latest)
	mustStatus(t, do(server, "POST", "/feedings", managerST, again), 303)
}

func TestTwoCorrectionsAtTheSameTimeLeaveOne(t *testing.T) {
	// The page check passed for both; the unique index of the real table refuses the second, and the handler says 409.
	server, store, _ := newTestServer(t)
	seedFeeding(store, "ST", feedingID, testNow.Add(-30*time.Hour), "f1")
	store.feedings["ST"] = append(store.feedings["ST"], Feeding{ID: "00000000-0000-0000-0000-0000000000bb", PondCode: "A1", FedOn: day(2026, 11, 30), Feed: "x", AmountKg: 1, CorrectsID: feedingID})
	racing := &racingStore{fakeStore: store}
	server.store = racing
	form := url.Values{"pond_code": {"A1"}, "fed_on": {"2026-11-30"}, "feed": {"Cám"}, "amount_kg": {"10"}, "corrects": {feedingID}}
	mustStatus(t, do(server, "POST", "/feedings", managerST, form), 409)
}

// racingStore reports the line as not yet corrected when the handler asks, like a second request that arrived at the same moment.
type racingStore struct{ *fakeStore }

func (r *racingStore) GetFeeding(ctx context.Context, htx, id string) (Feeding, bool, error) {
	line, found, err := r.fakeStore.GetFeeding(ctx, htx, id)
	line.Corrected = false
	return line, found, err
}
