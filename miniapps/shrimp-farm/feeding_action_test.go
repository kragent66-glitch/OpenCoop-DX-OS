// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

// feedingAction posts a record-feeding body as the web's executor: the approver in the acting headers, the sender in the requested ones.
func feedingAction(server *Server, body string, withRequester bool, at string) *httptest.ResponseRecorder {
	extra := []string{"X-Dxos-Acting-Sub", "u9", "X-Dxos-Acting-Role", "manager", "X-Dxos-Acting-Htx", "ST"}
	if withRequester {
		extra = append(extra, "X-Dxos-Requested-By-Sub", "kc-farmer", "X-Dxos-Requested-By-Name", "Nguy%E1%BB%85n%20Th%E1%BB%8B%20Hoa",
			"X-Dxos-Requested-By-Role", "farmer", "X-Dxos-Requested-At", at)
	}
	return doBody(server, "POST", "/agent/actions/record-feeding", actorToken, "application/json", body, extra...)
}

func TestRecordFeedingWritesTheLineAsTheSender(t *testing.T) {
	server, store, _ := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	// 17:30 UTC on the 1st is 00:30 on the 2nd in Vietnam.
	mustStatus(t, feedingAction(server, `{"pond_code":"A1","feed_type":"thức ăn số 2","amount_kg":12}`, true, "2026-12-01T17:30:00Z"), 200)
	if len(store.feedings["ST"]) != 1 {
		t.Fatalf("feedings = %+v, want one", store.feedings["ST"])
	}
	line := store.feedings["ST"][0]
	if line.RecordedBySub != "kc-farmer" || line.RecordedByName != "Nguyễn Thị Hoa" {
		t.Errorf("recorded by %q / %q, want the sender and not the approver", line.RecordedBySub, line.RecordedByName)
	}
	if want := time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC); !line.FedOn.Equal(want) {
		t.Errorf("fed_on = %v, want the Vietnam day %v", line.FedOn, want)
	}
	if line.PondCode != "A1" || line.Feed != "thức ăn số 2" || line.AmountKg != 12 {
		t.Errorf("line = %+v", line)
	}
}

func TestRecordFeedingNeedsTheSender(t *testing.T) {
	server, store, _ := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	rec := feedingAction(server, `{"pond_code":"A1","feed_type":"x","amount_kg":1}`, false, "")
	mustStatus(t, rec, 400)
	contains(t, rec, "Thiếu người ghi nhật ký.")
	if len(store.feedings["ST"]) != 0 {
		t.Error("a line was written without a sender")
	}
}

func TestRecordFeedingRefusesAnInactiveOrForeignPond(t *testing.T) {
	server, store, _ := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"OLD": {Code: "OLD", Active: false}}
	store.ponds["TC"] = map[string]Pond{"T1": {Code: "T1", Active: true}}
	for _, code := range []string{"OLD", "ZZ", "T1"} {
		rec := feedingAction(server, `{"pond_code":"`+code+`","feed_type":"x","amount_kg":1}`, true, "2026-12-01T03:00:00Z")
		mustStatus(t, rec, 400)
		contains(t, rec, "Ao "+code+" không có hoặc đã ngừng nuôi.")
	}
	if len(store.feedings["ST"]) != 0 {
		t.Error("a line was written for a pond that is not active")
	}
}

func TestRecordFeedingRevalidatesThePayload(t *testing.T) {
	server, store, _ := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	for _, body := range []string{
		`{"pond_code":"A1","feed_type":"x","amount_kg":1,"extra":1}`,
		`{"pond_code":"A1","feed_type":"x"}`,
		`{"pond_code":"A1","feed_type":"","amount_kg":1}`,
		`{"pond_code":"A1","feed_type":"` + strings.Repeat("ă", 61) + `","amount_kg":1}`,
		`{"pond_code":"A1","feed_type":"x","amount_kg":0}`,
		`{"pond_code":"A1","feed_type":"x","amount_kg":1.5}`,
		`{"pond_code":"A1","feed_type":"x","amount_kg":"12"}`,
		`{"pond_code":"A1","feed_type":"x","amount_kg":100001}`, `{"pond_code":"A1","feed_type":"x","amount_kg":99999999999999999999}`,
		`{"pond_code":"a/b","feed_type":"x","amount_kg":1}`,
		`not json`,
	} {
		rec := feedingAction(server, body, true, "2026-12-01T03:00:00Z")
		mustStatus(t, rec, 400)
		contains(t, rec, "message_vi")
	}
	mustStatus(t, feedingAction(server, `{"pond_code":"A1","feed_type":"`+strings.Repeat("ă", 60)+`","amount_kg":200}`, true, "2026-12-01T03:00:00Z"), 200)
	if len(store.feedings["ST"]) != 1 {
		t.Errorf("feedings = %d, want only the valid one", len(store.feedings["ST"]))
	}
}

func TestRecordFeedingIsForTheActorAndAnApprover(t *testing.T) {
	server, store, _ := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	body := `{"pond_code":"A1","feed_type":"x","amount_kg":1}`
	mustStatus(t, doBody(server, "POST", "/agent/actions/record-feeding", managerST, "application/json", body), http.StatusForbidden)
	rec := doBody(server, "POST", "/agent/actions/record-feeding", actorToken, "application/json", body,
		"X-Dxos-Acting-Sub", "u9", "X-Dxos-Acting-Role", "farmer", "X-Dxos-Acting-Htx", "ST")
	mustStatus(t, rec, 401) // a farmer does not approve
	if len(store.feedings["ST"]) != 0 {
		t.Error("a line was written")
	}
}

func checkRequest(server *Server, query, role string) *httptest.ResponseRecorder {
	return doBody(server, "GET", "/agent/checks/pond_active"+query, actorToken, "", "",
		"X-Dxos-Acting-Sub", "u9", "X-Dxos-Acting-Role", role, "X-Dxos-Acting-Htx", "ST")
}

func TestPondActiveCheckAnswersOkOrTheReason(t *testing.T) {
	server, store, _ := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}, "OLD": {Code: "OLD", Active: false}}
	store.ponds["TC"] = map[string]Pond{"T1": {Code: "T1", Active: true}}
	var got struct {
		OK       bool   `json:"ok"`
		ReasonVI string `json:"reason_vi"`
	}
	decodeJSON(t, checkRequest(server, "?pond_code=A1&feed_type=x&amount_kg=3", "farmer"), &got)
	if !got.OK || got.ReasonVI != "" {
		t.Errorf("active pond: %+v", got)
	}
	for _, code := range []string{"OLD", "ZZ", "T1", ""} {
		rec := checkRequest(server, "?pond_code="+code, "farmer")
		mustStatus(t, rec, 200)
		decodeJSON(t, rec, &got)
		if got.OK || got.ReasonVI != "Ao "+code+" không có hoặc đã ngừng nuôi." {
			t.Errorf("pond %q: %+v", code, got)
		}
	}
	mustStatus(t, doBody(server, "GET", "/agent/checks/pond_active?pond_code=A1", managerST, "", ""), http.StatusForbidden)
	mustStatus(t, doBody(server, "GET", "/agent/checks/unknown?pond_code=A1", actorToken, "", "",
		"X-Dxos-Acting-Sub", "u9", "X-Dxos-Acting-Role", "farmer", "X-Dxos-Acting-Htx", "ST"), http.StatusNotFound)
	store.failOn = "GetPond"
	mustStatus(t, checkRequest(server, "?pond_code=A1", "farmer"), http.StatusInternalServerError)
}

func TestRecordFeedingRefusesAnAmountOverTheBound(t *testing.T) {
	server, store, _ := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Active: true}}
	rec := feedingAction(server, `{"pond_code":"A1","feed_type":"x","amount_kg":201}`, true, "2026-12-01T03:00:00Z")
	mustStatus(t, rec, 400)
	contains(t, rec, "Một lần cho ăn trên 200 kg là bất thường với một ao của HTX; kiểm lại số kg.")
	mustStatus(t, feedingAction(server, `{"pond_code":"A1","feed_type":"x","amount_kg":200}`, true, "2026-12-01T03:00:00Z"), 200)
	if len(store.feedings["ST"]) != 1 {
		t.Errorf("feedings = %d, want only the 200 kg line", len(store.feedings["ST"]))
	}
	manifest, err := os.ReadFile("app.yaml")
	if err != nil {
		t.Fatal(err)
	}
	if want := fmt.Sprintf("amount_kg: { max: %d, reason_vi: %q }", maxFeedingBoundKg, msgFeedingOverBound); !strings.Contains(string(manifest), want) {
		t.Errorf("app.yaml lacks %q", want)
	}
}

func TestFeedingConstantsMatchTheManifest(t *testing.T) {
	if maxActionFeedChars != 60 || !ValidPondCode(strings.Repeat("a", 40)) || ValidPondCode(strings.Repeat("a", 41)) {
		t.Errorf("the feed_type limit (%d) and the pond code length must equal the manifest's 60 and 40", maxActionFeedChars)
	}
}

func TestFeedingActionMatchesTheManifest(t *testing.T) {
	manifest, err := os.ReadFile("app.yaml")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"version: 0.8.0", `core: ">=1.45.0"`, "checks_path: /agent/checks", "name: record_feeding",
		"path: /agent/actions/record-feeding", "origins: [user]", "starters: [farmer, officer, manager]", "editable: [amount_kg]",
		"photo: optional", "max: 200", "feed_type: { type: string, minLength: 1, maxLength: 60 }", "pond_code: { type: string, minLength: 1, maxLength: 40 }", "checks: [pond_active]", "ao A1 cho ăn 12 kg thức ăn số 2",
		"Một lần cho ăn trên 200 kg là bất thường với một ao của HTX; kiểm lại số kg.", "Ghi nhật ký cho ăn"} {
		if !strings.Contains(string(manifest), want) {
			t.Errorf("app.yaml lacks %q", want)
		}
	}
}
