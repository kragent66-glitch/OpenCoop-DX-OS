// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestCoreClientSendsTheKeyAndTheCooperative(t *testing.T) {
	var seen []*http.Request
	var bodies []map[string]any
	core := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var body map[string]any
		_ = json.Unmarshal(raw, &body)
		seen, bodies = append(seen, r), append(bodies, body)
		if r.URL.Path == corePath+"/redirect" {
			http.Redirect(w, r, "http://127.0.0.1:1/elsewhere", http.StatusFound)
			return
		}
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte("{}"))
	}))
	defer core.Close()
	client := NewCoreClient(core.URL, "secret-key")
	ctx := context.Background()
	if err := client.RecordAudit(ctx, Caller{Htx: "MX"}, "AWD_RECORDED", "plot:R1", map[string]any{"level_cm": -5}); err != nil {
		t.Fatal(err)
	}
	if err := client.EmitEvent(ctx, Caller{Authorization: "Bearer abc"}, "harvest_lot.recorded", "harvest_lot:X", map[string]any{"weight_kg": 5}); err != nil {
		t.Fatal(err)
	}
	if seen[0].URL.Path != "/api/internal/apps/core/audit/events" || seen[0].Header.Get("X-Dxos-Htx") != "MX" || seen[0].Header.Get("X-Dxos-App-Gateway") != "secret-key" || seen[0].Header.Get("Authorization") != "" {
		t.Errorf("audit request: %s %v", seen[0].URL.Path, seen[0].Header)
	}
	if bodies[0]["op"] != "AWD_RECORDED" || bodies[0]["subject"] != "plot:R1" {
		t.Errorf("audit body = %v", bodies[0])
	}
	if seen[1].URL.Path != "/api/internal/apps/core/events" || seen[1].Header.Get("Authorization") != "Bearer abc" || seen[1].Header.Get("X-Dxos-Htx") != "" {
		t.Errorf("event request: %s %v", seen[1].URL.Path, seen[1].Header)
	}
	if bodies[1]["topic"] != "harvest_lot.recorded" || bodies[1]["payload"].(map[string]any)["weight_kg"] != float64(5) {
		t.Errorf("event body = %v", bodies[1])
	}
	if err := client.RecordAudit(ctx, Caller{}, "X", "y", nil); err == nil {
		t.Error("a call without a caller was sent")
	}
	if err := client.RecordAudit(ctx, Caller{Htx: "MX", Authorization: "Bearer a"}, "X", "y", nil); err == nil {
		t.Error("a call with two callers was sent")
	}
	if err := client.do(ctx, Caller{Htx: "MX"}, http.MethodGet, "/redirect", nil, nil); err == nil || strings.Contains(err.Error(), "secret-key") {
		t.Errorf("redirect error = %v", err)
	}
}

func TestCoreErrorsCarryNoSecret(t *testing.T) {
	core := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"error":{"code":"SERVICE_NOT_DECLARED","message":"x"}}`))
	}))
	defer core.Close()
	err := NewCoreClient(core.URL, "secret-key").EmitEvent(context.Background(), Caller{Htx: "MX"}, "a.b", "s", nil)
	failure, ok := err.(*CoreError)
	if !ok || failure.Status != 403 || failure.Code != "SERVICE_NOT_DECLARED" || strings.Contains(err.Error(), "secret-key") {
		t.Errorf("err = %v", err)
	}
	if err := NewCoreClient(core.URL, "").RecordAudit(context.Background(), Caller{Htx: "MX"}, "X", "y", nil); err == nil {
		t.Error("a call without the key was sent")
	}
}

func TestHouseholdsQueryUsesTheUserTokenAndRole(t *testing.T) {
	var role, auth string
	core := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		role, auth = r.Header.Get("X-Hasura-Role"), r.Header.Get("Authorization")
		_, _ = w.Write([]byte(`{"data":{"households":[{"id":"hh1","name":"Hộ Một","keycloak_user_id":"u1"}]}}`))
	}))
	defer core.Close()
	list, err := NewCoreClient(core.URL, "k").Households(context.Background(), "Bearer abc", "officer")
	if err != nil || len(list) != 1 || list[0].KeycloakUserID != "u1" || role != "officer" || auth != "Bearer abc" {
		t.Errorf("list = %+v, role %q, auth %q, err %v", list, role, auth, err)
	}
	if _, err := NewCoreClient(core.URL, "k").Households(context.Background(), "", "officer"); err == nil {
		t.Error("households were read without a token")
	}
}

// The upload is the two calls of the files service: POST /files for a key, PUT /files/content with the bytes.
func TestFilesServiceCalls(t *testing.T) {
	type call struct{ Method, Path, Query, Type string }
	var calls []call
	var putBody []byte
	core := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, call{r.Method, r.URL.Path, r.URL.RawQuery, r.Header.Get("Content-Type")})
		raw, _ := io.ReadAll(r.Body)
		switch {
		case r.Method == "POST" && strings.HasSuffix(r.URL.Path, "/files"):
			var body map[string]any
			_ = json.Unmarshal(raw, &body)
			if body["filename"] != "ong.jpg" || body["content_type"] != "image/jpeg" || body["size_bytes"] != float64(3) {
				t.Errorf("POST /files body = %v", body)
			}
			_, _ = w.Write([]byte(`{"key":"MX/files/k1"}`))
		case r.Method == "PUT":
			putBody = raw
			w.WriteHeader(http.StatusNoContent)
		case strings.HasSuffix(r.URL.Path, "/files/status"):
			_, _ = w.Write([]byte(`{"status":"clean"}`))
		case strings.HasSuffix(r.URL.Path, "/files/content"):
			w.Header().Set("Content-Type", "image/jpeg")
			_, _ = w.Write([]byte("abc"))
		}
	}))
	defer core.Close()
	client, ctx, who := NewCoreClient(core.URL, "k"), context.Background(), Caller{Authorization: "Bearer a"}
	key, err := client.UploadFile(ctx, who, "ong.jpg", "image/jpeg", []byte("abc"))
	if err != nil || key != "MX/files/k1" || string(putBody) != "abc" || calls[1].Method != "PUT" || calls[1].Query != "key=MX%2Ffiles%2Fk1" || calls[1].Type != "image/jpeg" {
		t.Errorf("upload = %q, %v, calls %+v", key, err, calls)
	}
	if status, err := client.FileStatus(ctx, who, key); err != nil || status != "clean" {
		t.Errorf("status = %q, %v", status, err)
	}
	if data, kind, err := client.FileContent(ctx, who, key); err != nil || string(data) != "abc" || kind != "image/jpeg" {
		t.Errorf("content = %q %q %v", data, kind, err)
	}
}

// An upload has its own, longer client timeout; the other core calls keep the short one.
func TestUploadHasItsOwnLongerTimeout(t *testing.T) {
	core := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(200 * time.Millisecond)
		if r.Method == "POST" && strings.HasSuffix(r.URL.Path, "/files") {
			_, _ = w.Write([]byte(`{"key":"MX/files/k1"}`))
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer core.Close()
	client := NewCoreClient(core.URL, "k")
	if client.HTTP.Timeout != 5*time.Second || client.UploadHTTP.Timeout != 30*time.Second {
		t.Fatalf("timeouts: calls %v, uploads %v", client.HTTP.Timeout, client.UploadHTTP.Timeout)
	}
	client.HTTP.Timeout, client.UploadHTTP.Timeout = 50*time.Millisecond, 3*time.Second
	who := Caller{Authorization: "Bearer a"}
	if _, err := client.UploadFile(context.Background(), who, "a.jpg", "image/jpeg", []byte("abc")); err != nil {
		t.Errorf("a slow upload failed: %v", err)
	}
	if err := client.RecordAudit(context.Background(), who, "X", "y", nil); err == nil {
		t.Error("a slow audit call was not cut by the short timeout")
	}
}
