// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

func sample(v float64, ago time.Duration) *Sample { return &Sample{Value: v, At: testNow.Add(-ago)} }

func TestAssessColdJudgesOnlyCurrentReadings(t *testing.T) {
	room := ColdRoom{MinTempC: 5, MaxTempC: 8}
	cases := map[string]struct {
		temp *Sample
		want ColdStatus
	}{
		"none":            {nil, ColdUnknown},
		"in range":        {sample(6.5, time.Minute), ColdOK},
		"on the edges":    {sample(8, time.Minute), ColdOK},
		"too warm":        {sample(8.1, time.Minute), ColdAlert},
		"too cold":        {sample(4.9, 10*time.Minute), ColdAlert},
		"old and too hot": {sample(12, 61*time.Minute), ColdStale},
	}
	for name, c := range cases {
		if got := AssessCold(room, c.temp, testNow); got != c.want {
			t.Errorf("%s: %s, want %s", name, got, c.want)
		}
	}
}

func TestColdRoomIsRegisteredInTheCoreFirst(t *testing.T) {
	server, store, core := newTestServer(t)
	form := url.Values{"code": {"KL-01"}, "name": {"Kho lạnh 1"}, "min_temp_c": {"5"}, "max_temp_c": {"8"}}
	core.failRegister = errNoCore
	mustStatus(t, do(server, "POST", "/manage/cold-rooms", manager, form), http.StatusBadGateway)
	if len(store.cold().rooms["BT"]) != 0 {
		t.Fatal("a room the core refused was saved")
	}
	core.failRegister = nil
	mustStatus(t, do(server, "POST", "/manage/cold-rooms", manager, form), http.StatusSeeOther)
	if room := store.cold().rooms["BT"]["KL-01"]; room.MaxTempC != 8 || !room.Active || core.registered[1] != "user:KL-01" {
		t.Errorf("room = %+v, registered = %v", room, core.registered)
	}
	for name, change := range map[string][2]string{"bad code": {"code", "K L"}, "no name": {"name", ""}, "upside down": {"min_temp_c", "9"}, "too hot": {"max_temp_c", "60"}} {
		f := url.Values{}
		for k, v := range form {
			f[k] = v
		}
		f.Set(change[0], change[1])
		if rec := do(server, "POST", "/manage/cold-rooms", manager, f); rec.Code != http.StatusUnprocessableEntity {
			t.Errorf("%s: status %d", name, rec.Code)
		}
	}
	mustStatus(t, do(server, "POST", "/manage/cold-rooms/KL-01/deactivate", officer, url.Values{}), http.StatusSeeOther)
	if store.cold().rooms["BT"]["KL-01"].Active || core.retired[0] != "user:KL-01" {
		t.Error("the room was not stopped in both places")
	}
	mustStatus(t, do(server, "POST", "/manage/cold-rooms/NOPE/deactivate", officer, url.Values{}), http.StatusNotFound)
}

func TestColdRoomPageAndDashboardShowTheReadings(t *testing.T) {
	server, store, core := newTestServer(t)
	_ = store.SaveColdRoom(bg, "BT", ColdRoom{Code: "KL-01", Name: "Kho 1", MinTempC: 5, MaxTempC: 8})
	_ = store.SaveColdRoom(bg, "BT", ColdRoom{Code: "KL-02", Name: "Kho 2", MinTempC: 5, MaxTempC: 8})
	core.coldLatest = map[string]ColdLatest{"KL-01": {Temperature: sample(9.4, 5*time.Minute), Humidity: sample(88, 5*time.Minute)},
		"KL-02": {Temperature: sample(6.1, 5*time.Minute)}}
	rec := do(server, "GET", "/manage/cold-rooms", officer, nil)
	mustContain(t, rec, "9.4 °C", "88.0 %", "Ngoài ngưỡng", "Trong ngưỡng", "htx/&lt;mã HTX&gt;/cold_room/")
	var answer struct {
		Cards []card `json:"cards"`
	}
	_ = json.Unmarshal(do(server, "GET", "/dashboards/overview", manager, nil).Body.Bytes(), &answer)
	found := false
	for _, c := range answer.Cards {
		if c.Label == "Kho lạnh ngoài ngưỡng" {
			found = true
			if c.Value != 1.0 || c.Status != "alert" {
				t.Errorf("card = %+v", c)
			}
		}
	}
	if !found {
		t.Errorf("no cold room card: %+v", answer.Cards)
	}
	core.failLatest = errNoCore
	mustContain(t, do(server, "GET", "/manage/cold-rooms", officer, nil), "Chưa lấy được số đo từ lõi", "Kho 1")
}

func TestLotNeedsAnActiveColdRoomOfTheCooperative(t *testing.T) {
	server, store, _ := lotsFixture(t)
	mustStatus(t, do(server, "POST", "/intake/batches", officer, batchForm("CN", "480", ticketIDs(store, "A/CN", "B/CN"))), http.StatusSeeOther)
	batch := store.packing().batches["BT"][0].ID
	mustStatus(t, do(server, "POST", "/intake/lots", manager, url.Values{"batch_id": {batch}, "cold_room_code": {"KL-99"}}), http.StatusUnprocessableEntity)
	_ = store.DeactivateColdRoom(bg, "BT", "KL-01")
	mustStatus(t, do(server, "POST", "/intake/lots", manager, url.Values{"batch_id": {batch}, "cold_room_code": {"KL-01"}}), http.StatusUnprocessableEntity)
}

func TestPublicTraceShowsTheColdRoomRange(t *testing.T) {
	server, store, core := lotsFixture(t)
	mustStatus(t, do(server, "POST", "/intake/batches", officer, batchForm("CN", "480", ticketIDs(store, "A/CN", "B/CN"))), http.StatusSeeOther)
	mustStatus(t, do(server, "POST", "/intake/lots", manager, url.Values{"batch_id": {store.packing().batches["BT"][0].ID}, "cold_room_code": {"KL-01"}}), http.StatusSeeOther)
	lot := store.packing().lots["BT"][0]
	core.coldReadings = map[string][]Reading{"KL-01/temperature": {{Value: 6.8}, {Value: 5.4}, {Value: 7.6}}}
	rec := do(server, "GET", "/public/BT/lot/"+lot.QRToken, "", nil)
	mustContain(t, rec, "KL-01: 5.4 đến 7.6 °C (3 số đo từ ngày đóng gói)")
	do(server, "GET", "/public/BT/lot/"+lot.QRToken, "", nil)
	if len(core.readingCalls) != 1 || core.readingCalls[0].Htx != "BT" {
		t.Errorf("reading calls = %+v (one, in app mode, then cached)", core.readingCalls)
	}
}

func TestPublicTraceSurvivesTheCoreBeingDown(t *testing.T) {
	server, store, core := lotsFixture(t)
	mustStatus(t, do(server, "POST", "/intake/batches", officer, batchForm("CN", "480", ticketIDs(store, "A/CN", "B/CN"))), http.StatusSeeOther)
	mustStatus(t, do(server, "POST", "/intake/lots", manager, url.Values{"batch_id": {store.packing().batches["BT"][0].ID}, "cold_room_code": {"KL-01"}}), http.StatusSeeOther)
	core.failReadings = errNoCore
	rec := do(server, "GET", "/public/BT/lot/"+store.packing().lots["BT"][0].QRToken, "", nil)
	mustStatus(t, rec, http.StatusOK)
	if strings.Contains(rec.Body.String(), "số đo từ ngày đóng gói") {
		t.Error("a range was shown without readings")
	}
}
