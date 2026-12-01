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
	if err := client.RecordAudit(ctx, Caller{Htx: "LN"}, "HARVEST_LOT_RECORDED", "lot:B1-261201-1", map[string]any{"quantity_kg": 5}); err != nil {
		t.Fatal(err)
	}
	if err := client.EmitEvent(ctx, Caller{Authorization: "Bearer abc"}, "export_batch.closed", "export_batch:X", map[string]any{"total_kg": 5}); err != nil {
		t.Fatal(err)
	}
	if seen[0].URL.Path != "/api/internal/apps/core/audit/events" || seen[0].Header.Get("X-Dxos-Htx") != "LN" || seen[0].Header.Get("X-Dxos-App-Gateway") != "secret-key" || seen[0].Header.Get("Authorization") != "" {
		t.Errorf("audit request: %s %v", seen[0].URL.Path, seen[0].Header)
	}
	if bodies[0]["op"] != "HARVEST_LOT_RECORDED" || bodies[0]["subject"] != "lot:B1-261201-1" {
		t.Errorf("audit body = %v", bodies[0])
	}
	if seen[1].URL.Path != "/api/internal/apps/core/events" || seen[1].Header.Get("Authorization") != "Bearer abc" || seen[1].Header.Get("X-Dxos-Htx") != "" {
		t.Errorf("event request: %s %v", seen[1].URL.Path, seen[1].Header)
	}
	if bodies[1]["topic"] != "export_batch.closed" || bodies[1]["subject"] != "export_batch:X" || bodies[1]["payload"].(map[string]any)["total_kg"] != float64(5) {
		t.Errorf("event body = %v", bodies[1])
	}
	// exactly one way of calling: both or neither is a bug of the caller
	if err := client.RecordAudit(ctx, Caller{}, "X", "y", nil); err == nil {
		t.Error("a call without a caller was sent")
	}
	if err := client.RecordAudit(ctx, Caller{Htx: "LN", Authorization: "Bearer a"}, "X", "y", nil); err == nil {
		t.Error("a call with two callers was sent")
	}
	// a redirect is not followed, so the key never goes elsewhere
	if err := client.do(ctx, Caller{Htx: "LN"}, http.MethodGet, "/redirect", nil, nil); err == nil || strings.Contains(err.Error(), "secret-key") {
		t.Errorf("redirect error = %v", err)
	}
}

func TestCoreErrorsCarryNoSecret(t *testing.T) {
	core := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"error":{"code":"SERVICE_NOT_DECLARED","message":"x"}}`))
	}))
	defer core.Close()
	err := NewCoreClient(core.URL, "secret-key").EmitEvent(context.Background(), Caller{Htx: "LN"}, "a.b", "s", nil)
	failure, ok := err.(*CoreError)
	if !ok || failure.Status != 403 || failure.Code != "SERVICE_NOT_DECLARED" || strings.Contains(err.Error(), "secret-key") {
		t.Errorf("err = %v", err)
	}
	if err := NewCoreClient(core.URL, "").RecordAudit(context.Background(), Caller{Htx: "LN"}, "X", "y", nil); err == nil {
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
