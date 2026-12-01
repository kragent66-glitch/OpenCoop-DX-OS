// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const testSecret = "s3cret-gateway-key"

// recordingCore answers every call with the given status and body and keeps the last request.
func recordingCore(t *testing.T, status int, body string) (*CoreClient, *http.Request, *atomic.Int32) {
	t.Helper()
	var last http.Request
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		last = *r.Clone(r.Context())
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(server.Close)
	return NewCoreClient(server.URL, testSecret), &last, &calls
}

func TestUserModeForwardsAuthorizationAndSendsNoHtx(t *testing.T) {
	core, last, _ := recordingCore(t, 200, "{}")
	err := core.RecordAudit(context.Background(), Caller{Authorization: "Bearer user-token"}, "HARVEST_RECORDED", "lot:ST-1", nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := last.Header.Get("Authorization"); got != "Bearer user-token" {
		t.Errorf("Authorization = %q", got)
	}
	if got := last.Header.Get("X-Dxos-Htx"); got != "" {
		t.Errorf("X-Dxos-Htx = %q, want none in user mode", got)
	}
	if got := last.Header.Get("X-Dxos-App-Gateway"); got != testSecret {
		t.Errorf("gateway header = %q", got)
	}
	if last.URL.Path != "/api/internal/apps/core/audit/events" {
		t.Errorf("path = %q", last.URL.Path)
	}
}

func TestAppModeSendsHtxAndNoAuthorization(t *testing.T) {
	core, last, _ := recordingCore(t, 200, "{}")
	if err := core.RecordAudit(context.Background(), Caller{Htx: "ST"}, "HARVEST_RECORDED", "lot:ST-1", nil); err != nil {
		t.Fatal(err)
	}
	if got := last.Header.Get("X-Dxos-Htx"); got != "ST" {
		t.Errorf("X-Dxos-Htx = %q", got)
	}
	if got := last.Header.Get("Authorization"); got != "" {
		t.Errorf("Authorization = %q, want none in app mode", got)
	}
}

func TestCallerNeedsExactlyOneMode(t *testing.T) {
	core, _, calls := recordingCore(t, 200, "{}")
	for name, who := range map[string]Caller{"neither": {}, "both": {Authorization: "Bearer x", Htx: "ST"}} {
		if err := core.RecordAudit(context.Background(), who, "HARVEST_RECORDED", "lot:ST-1", nil); err == nil {
			t.Errorf("%s: want an error", name)
		}
	}
	if calls.Load() != 0 {
		t.Errorf("the core was called %d times", calls.Load())
	}
}

func TestSecretNeverLoggedNorReturned(t *testing.T) {
	var logs bytes.Buffer
	log.SetOutput(&logs)
	t.Cleanup(func() { log.SetOutput(io.Discard) })
	// A core that is down, one that refuses, and one that redirects.
	down := NewCoreClient("http://127.0.0.1:1", testSecret)
	err := down.RecordAudit(context.Background(), Caller{Htx: "ST"}, "HARVEST_RECORDED", "lot:ST-1", nil)
	if err == nil || strings.Contains(err.Error(), testSecret) {
		t.Errorf("down: err = %v", err)
	}
	refusing, _, _ := recordingCore(t, 403, `{"error":{"code":"APP_NOT_ENABLED","message":"no"}}`)
	err = refusing.RecordAudit(context.Background(), Caller{Htx: "ST"}, "HARVEST_RECORDED", "lot:ST-1", nil)
	var failure *CoreError
	if !errors.As(err, &failure) || failure.Code != "APP_NOT_ENABLED" || failure.Status != 403 {
		t.Errorf("refusing: err = %v", err)
	}
	if strings.Contains(logs.String(), testSecret) {
		t.Error("the secret was logged")
	}
}

func TestRedirectIsNotFollowed(t *testing.T) {
	var followed atomic.Bool
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { followed.Store(true) }))
	defer target.Close()
	redirector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusFound)
	}))
	defer redirector.Close()
	err := NewCoreClient(redirector.URL, testSecret).RecordAudit(context.Background(), Caller{Htx: "ST"}, "HARVEST_RECORDED", "lot:ST-1", nil)
	if err == nil || followed.Load() {
		t.Errorf("err = %v, followed = %v", err, followed.Load())
	}
}

func TestInvalidPondCodeIsRefusedBeforeAnyCoreCall(t *testing.T) {
	core, _, calls := recordingCore(t, 200, "{}")
	ctx, who := context.Background(), Caller{Htx: "ST"}
	for _, code := range []string{"a/b", "a+b", "#", "", strings.Repeat("a", 41), "../x", "a b"} {
		if err := core.RegisterPond(ctx, who, code, "Ao", 100); !errors.Is(err, errInvalidPondCode) {
			t.Errorf("RegisterPond(%q) = %v", code, err)
		}
		if err := core.RetirePond(ctx, who, code); !errors.Is(err, errInvalidPondCode) {
			t.Errorf("RetirePond(%q) = %v", code, err)
		}
		if _, err := core.PondReadings(ctx, who, code, "ph", time.Now(), 0); !errors.Is(err, errInvalidPondCode) {
			t.Errorf("PondReadings(%q) = %v", code, err)
		}
	}
	if calls.Load() != 0 {
		t.Errorf("the core was called %d times", calls.Load())
	}
}

func TestRegisterPondPutsTheAsset(t *testing.T) {
	core, last, _ := recordingCore(t, 201, "{}")
	if err := core.RegisterPond(context.Background(), Caller{Authorization: "Bearer u"}, "A1", "Ao 1", 1200); err != nil {
		t.Fatal(err)
	}
	if last.Method != http.MethodPut || last.URL.Path != "/api/internal/apps/core/assets/pond/A1" {
		t.Errorf("%s %s", last.Method, last.URL.Path)
	}
}

func TestRetirePondIgnoresNotFound(t *testing.T) {
	core, _, _ := recordingCore(t, 404, `{"error":{"code":"NOT_FOUND","message":"x"}}`)
	if err := core.RetirePond(context.Background(), Caller{Htx: "ST"}, "A1"); err != nil {
		t.Errorf("err = %v", err)
	}
}

func TestLatestByPondReadsNgsiEntities(t *testing.T) {
	body := `[{"id":"urn:ngsi-ld:FishContainment:ST:A1","type":"FishContainment","name":{"type":"Property","value":"Ao 1"},
	  "dissolvedOxygen":{"type":"Property","value":3.5,"observedAt":"2026-11-30T02:50:00Z"},"ph":{"type":"Property","value":8.1,"observedAt":"2026-11-30T01:00:00Z"}},
	  {"id":"urn:ngsi-ld:FishContainment:ST:B1","type":"FishContainment"}]`
	core, last, _ := recordingCore(t, 200, body)
	got, err := core.LatestByPond(context.Background(), Caller{Authorization: "Bearer u"})
	if err != nil {
		t.Fatal(err)
	}
	if last.URL.RawQuery != "type=FishContainment" {
		t.Errorf("query = %q", last.URL.RawQuery)
	}
	wantAt := time.Date(2026, 11, 30, 2, 50, 0, 0, time.UTC)
	if a := got["A1"]; a.DissolvedOxygen == nil || a.DissolvedOxygen.Value != 3.5 || !a.DissolvedOxygen.At.Equal(wantAt) || a.PH == nil || a.PH.Value != 8.1 || a.Salinity != nil {
		t.Errorf("A1 = %+v", a)
	}
	if b, ok := got["B1"]; !ok || b.DissolvedOxygen != nil {
		t.Errorf("B1 = %+v, %v", b, ok)
	}
}

func TestPondReadingsAsksForOneSensorSince(t *testing.T) {
	body := `{"readings":[{"sensor":"dissolved_oxygen","ts":"2026-11-30T10:00:00Z","value":3.2}]}`
	core, last, _ := recordingCore(t, 200, body)
	since := time.Date(2026, 11, 30, 9, 0, 0, 0, time.UTC)
	got, err := core.PondReadings(context.Background(), Caller{Htx: "ST"}, "A1", "dissolved_oxygen", since, 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].Value != 3.2 {
		t.Errorf("readings = %+v", got)
	}
	if q := last.URL.Query(); q.Get("sensor") != "dissolved_oxygen" || q.Get("from") != "2026-11-30T09:00:00Z" || q.Get("limit") != "100" {
		t.Errorf("query = %v", q)
	}
}

func TestAuditEventsReadsTheDataEnvelope(t *testing.T) {
	body := `{"data":{"events":[{"op":"HARVEST_RECORDED","subject":"lot:ST-1","event_hash":"abc","recorded_at":"2026-11-30T10:00:00Z"}],"chain_intact":true}}`
	core, last, _ := recordingCore(t, 200, body)
	got, err := core.AuditEvents(context.Background(), Caller{Htx: "ST"}, "lot:ST-1")
	if err != nil {
		t.Fatal(err)
	}
	if !got.ChainIntact || len(got.Events) != 1 || got.Events[0].EventHash != "abc" {
		t.Errorf("result = %+v", got)
	}
	if last.URL.Query().Get("subject") != "lot:ST-1" {
		t.Errorf("query = %v", last.URL.Query())
	}
}

func TestNotifyBodyHasAudienceLinkAndChannels(t *testing.T) {
	var body string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		body = string(raw)
		w.WriteHeader(http.StatusAccepted)
	}))
	defer server.Close()
	n := Notification{Roles: []string{"manager"}, Title: "Thiếu oxy", Body: "Ao A1", Link: "/manager/apps/shrimp-farm/ponds"}
	if err := NewCoreClient(server.URL, testSecret).Notify(context.Background(), Caller{Htx: "ST"}, n); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"roles":["manager"]`, `"title_vi":"Thiếu oxy"`, `"link":"/manager/apps/shrimp-farm/ponds"`, `"in_app"`} {
		if !strings.Contains(body, want) {
			t.Errorf("body %s lacks %s", body, want)
		}
	}
	if strings.Contains(body, "htx") {
		t.Errorf("body carries a cooperative: %s", body)
	}
	if err := NewCoreClient(server.URL, testSecret).Notify(context.Background(), Caller{Htx: "ST"}, Notification{Roles: []string{"manager"}, Title: "a", Body: "b"}); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(body, "link") {
		t.Errorf("an empty link must be left out: %s", body)
	}
}

func TestHouseholdsAsksHasuraWithTheUsersTokenAndRoleOnly(t *testing.T) {
	core, last, _ := recordingCore(t, 200, `{"data":{"households":[{"id":"hh1","name":"Hộ A"}]}}`)
	list, err := core.Households(context.Background(), "Bearer user-token", "officer")
	if err != nil || len(list) != 1 || list[0].ID != "hh1" || list[0].Name != "Hộ A" {
		t.Fatalf("households = %+v, %v", list, err)
	}
	if last.URL.Path != "/api/data/graphql" || last.Method != "POST" {
		t.Errorf("request = %s %s", last.Method, last.URL.Path)
	}
	if last.Header.Get("Authorization") != "Bearer user-token" || last.Header.Get("X-Hasura-Role") != "officer" {
		t.Errorf("headers = %v", last.Header)
	}
	if last.Header.Get("X-Dxos-App-Gateway") != "" || last.Header.Get("X-Dxos-Htx") != "" {
		t.Error("the app key or a cooperative went to the data route")
	}
}

func TestHouseholdsFailsOnAGraphQLErrorOrNoToken(t *testing.T) {
	for _, body := range []string{`{"errors":[{"message":"field not found"}]}`, `{"data":{}}`, `not json`} {
		core, _, _ := recordingCore(t, 200, body)
		if _, err := core.Households(context.Background(), "Bearer t", "manager"); err == nil {
			t.Errorf("no error for %s", body)
		}
	}
	core, _, calls := recordingCore(t, 200, `{"data":{"households":[]}}`)
	if list, err := core.Households(context.Background(), "Bearer t", "farmer"); err != nil || len(list) != 0 {
		t.Errorf("an empty list is an answer: %v %v", list, err)
	}
	if _, err := core.Households(context.Background(), "", "manager"); err == nil || calls.Load() != 1 {
		t.Error("a call without a token went out")
	}
	failing, _, _ := recordingCore(t, 401, `{}`)
	if _, err := failing.Households(context.Background(), "Bearer t", "manager"); err == nil {
		t.Error("a 401 is not an answer")
	}
}

func TestUploadFileAsksForAKeyThenSendsTheBytesThroughTheGateway(t *testing.T) {
	type seen struct {
		method, path, query, contentType, auth, gateway string
		body                                            []byte
	}
	var calls []seen
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		calls = append(calls, seen{r.Method, r.URL.Path, r.URL.RawQuery, r.Header.Get("Content-Type"), r.Header.Get("Authorization"), r.Header.Get("X-Dxos-App-Gateway"), body})
		if r.Method == http.MethodPost {
			w.WriteHeader(201)
			_, _ = io.WriteString(w, `{"key":"apps/shrimp-farm/ST/0b0a1c52-6f0e-4c27-9a53-1b1d6d0a7d11/kiem-dich-h1.jpg","upload_url":"http://minio/x","expires_in":300}`)
			return
		}
		w.WriteHeader(201)
		_, _ = io.WriteString(w, `{"status":"pending"}`)
	}))
	t.Cleanup(server.Close)
	core := NewCoreClient(server.URL, testSecret)
	content := []byte{0xff, 0xd8, 0xff, 1, 2, 3}
	key, err := core.UploadFile(context.Background(), Caller{Authorization: "Bearer u"}, "kiem-dich-H1.jpg", "image/jpeg", content)
	if err != nil || key != "apps/shrimp-farm/ST/0b0a1c52-6f0e-4c27-9a53-1b1d6d0a7d11/kiem-dich-h1.jpg" {
		t.Fatalf("key = %q, %v", key, err)
	}
	if len(calls) != 2 {
		t.Fatalf("calls = %d, want POST /files then PUT /files/content", len(calls))
	}
	first, second := calls[0], calls[1]
	if first.method != "POST" || first.path != "/api/internal/apps/core/files" || !strings.Contains(string(first.body), `"size_bytes":6`) ||
		!strings.Contains(string(first.body), `"content_type":"image/jpeg"`) || first.gateway != testSecret || first.auth != "Bearer u" {
		t.Errorf("first call = %+v", first)
	}
	if second.method != "PUT" || second.path != "/api/internal/apps/core/files/content" || second.contentType != "image/jpeg" ||
		!bytes.Equal(second.body, content) || second.gateway != testSecret || !strings.Contains(second.query, "key=apps%2Fshrimp-farm%2FST%2F") {
		t.Errorf("second call = %+v", second)
	}
}

func TestUploadFileStopsWhenTheCoreRefusesTheKeyOrTheBytes(t *testing.T) {
	core, _, calls := recordingCore(t, 403, `{"error":{"code":"SERVICE_NOT_DECLARED"}}`)
	if _, err := core.UploadFile(context.Background(), Caller{Authorization: "Bearer u"}, "a.jpg", "image/jpeg", []byte{1}); err == nil || calls.Load() != 1 {
		t.Errorf("err = %v after %d calls", err, calls.Load())
	}
	empty, _, _ := recordingCore(t, 201, `{}`)
	if _, err := empty.UploadFile(context.Background(), Caller{Authorization: "Bearer u"}, "a.jpg", "image/jpeg", []byte{1}); err == nil {
		t.Error("an answer without a key was taken")
	}
}

func TestFileStatusAndContent(t *testing.T) {
	core, last, _ := recordingCore(t, 200, `{"status":"clean"}`)
	state, err := core.FileStatus(context.Background(), Caller{Authorization: "Bearer u"}, "apps/shrimp-farm/ST/u/a.jpg")
	if err != nil || state != "clean" || last.URL.Path != "/api/internal/apps/core/files/status" || last.URL.Query().Get("key") != "apps/shrimp-farm/ST/u/a.jpg" {
		t.Errorf("status = %q, %v, %s", state, err, last.URL)
	}
	content, contentType, err := core.FileContent(context.Background(), Caller{Authorization: "Bearer u"}, "apps/shrimp-farm/ST/u/a.jpg")
	if err != nil || string(content) != `{"status":"clean"}` || contentType == "" || last.Method != "GET" ||
		last.URL.Path != "/api/internal/apps/core/files/content" || last.URL.Query().Get("key") != "apps/shrimp-farm/ST/u/a.jpg" {
		t.Errorf("content = %q %q, %v, %s %s", content, contentType, err, last.Method, last.URL)
	}
	refused, _, _ := recordingCore(t, 409, `{"error":{"code":"FILE_NOT_CLEAN"}}`)
	_, _, err = refused.FileContent(context.Background(), Caller{Authorization: "Bearer u"}, "k")
	var failure *CoreError
	if !errors.As(err, &failure) || failure.Status != 409 || failure.Code != "FILE_NOT_CLEAN" {
		t.Errorf("err = %v", err)
	}
}
