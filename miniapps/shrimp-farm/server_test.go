// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"testing"
	"time"
)

func TestGatewayGuard(t *testing.T) {
	server, _, _ := newTestServer(t)
	manager := userToken("u1", "Quan Ly", "ST", "manager")
	cases := []struct {
		name   string
		method string
		path   string
		extra  []string
		want   int
	}{
		{"healthz needs no header", "GET", "/healthz", []string{"X-Dxos-App-Gateway", ""}, 200},
		{"no gateway header", "GET", "/ponds", []string{"X-Dxos-App-Gateway", ""}, 403},
		{"wrong gateway header", "GET", "/ponds", []string{"X-Dxos-App-Gateway", "guess"}, 403},
		{"a prefix of the secret", "GET", "/ponds", []string{"X-Dxos-App-Gateway", testSecret[:5]}, 403},
		{"the secret and more", "GET", "/ponds", []string{"X-Dxos-App-Gateway", testSecret + "x"}, 403},
		{"public page also needs it", "GET", "/public/ST/lot/ST-20261130-1", []string{"X-Dxos-App-Gateway", ""}, 403},
		{"right header", "GET", "/ponds", nil, 200},
		{"healthz is GET only", "POST", "/healthz", []string{"X-Dxos-App-Gateway", ""}, 403},
	}
	for _, c := range cases {
		rec := do(server, c.method, c.path, manager, nil, c.extra...)
		if rec.Code != c.want {
			t.Errorf("%s: status %d, want %d", c.name, rec.Code, c.want)
		}
	}
}

func TestEmptySecretRefusesEverythingButHealthz(t *testing.T) {
	server := NewServer(newFakeStore(), &fakeCore{}, Config{Secret: "", Now: func() time.Time { return testNow }})
	for _, header := range []string{"", "anything"} {
		rec := do(server, "GET", "/ponds", userToken("u1", "A", "ST", "manager"), nil, "X-Dxos-App-Gateway", header)
		if rec.Code != 403 {
			t.Errorf("header %q: status %d, want 403", header, rec.Code)
		}
	}
	if rec := do(server, "GET", "/healthz", "", nil, "X-Dxos-App-Gateway", ""); rec.Code != 200 {
		t.Errorf("healthz: %d", rec.Code)
	}
}

func TestProtectedRoutesNeedAToken(t *testing.T) {
	server, _, _ := newTestServer(t)
	for _, path := range []string{"/ponds", "/feedings", "/harvests", "/dashboards/overview"} {
		mustStatus(t, do(server, "GET", path, "", nil), http.StatusUnauthorized)
	}
	mustStatus(t, do(server, "GET", "/ponds", "Bearer not-a-jwt", nil), http.StatusUnauthorized)
	// A cooperative claim that is not a cooperative code is no token at all.
	for _, htx := range []string{"", "st", "S T", "ST/../TC", "A234567890123456789012"} {
		mustStatus(t, do(server, "GET", "/ponds", userToken("u1", "A", htx, "manager"), nil), http.StatusUnauthorized)
	}
}

func TestRolesAreCheckedInTheHandlers(t *testing.T) {
	server, _, _ := newTestServer(t)
	roles := map[string]map[string]int{ // role -> "METHOD path" -> status
		"manager":    {"GET /ponds": 200, "GET /feedings": 200, "GET /harvests": 200, "GET /dashboards/overview": 200},
		"officer":    {"GET /ponds": 200, "GET /feedings": 200, "GET /harvests": 200, "GET /dashboards/overview": 200},
		"farmer":     {"GET /ponds": 200, "GET /feedings": 200, "GET /harvests": 403, "GET /dashboards/overview": 403, "POST /ponds": 403, "POST /harvests": 403},
		"accountant": {"GET /ponds": 403, "GET /feedings": 403, "GET /harvests": 403, "GET /dashboards/overview": 403},
	}
	for role, expectations := range roles {
		for call, want := range expectations {
			method, path := splitCall(call)
			rec := do(server, method, path, userToken("u1", "A", "ST", role), nil)
			if rec.Code != want {
				t.Errorf("%s %s: status %d, want %d", role, call, rec.Code, want)
			}
		}
	}
	// A user token with no role, or the agent role, is not a user of these pages.
	mustStatus(t, do(server, "GET", "/ponds", userToken("u1", "A", "ST"), nil), http.StatusForbidden)
	mustStatus(t, do(server, "GET", "/ponds", userToken("a1", "", "ST", "agent"), nil), http.StatusForbidden)
}

func splitCall(call string) (string, string) {
	for i := range call {
		if call[i] == ' ' {
			return call[:i], call[i+1:]
		}
	}
	return call, ""
}

func TestRootRedirectsToPonds(t *testing.T) {
	server, _, _ := newTestServer(t)
	rec := do(server, "GET", "/?theme=dark", userToken("u1", "A", "ST", "manager"), nil)
	mustStatus(t, rec, http.StatusSeeOther)
	if got := rec.Header().Get("Location"); got != "/apps/shrimp-farm/ponds?theme=dark" {
		t.Errorf("Location = %q", got)
	}
}

func TestThemeIsKeptOnlyWhenKnown(t *testing.T) {
	server, _, _ := newTestServer(t)
	manager := userToken("u1", "A", "ST", "manager")
	dark := do(server, "GET", "/ponds?theme=dark", manager, nil)
	contains(t, dark, `data-theme="dark"`, `href="/dxos-app.css"`)
	odd := do(server, "GET", "/ponds?theme="+"%22%3E%3Cscript%3E", manager, nil)
	lacks(t, odd, "data-theme", "<script")
}

func TestReadClaimsActorTokenTakesThePersonFromHeaders(t *testing.T) {
	actor := "Bearer " + jwt(map[string]any{"sub": "svc", "azp": "dxos-apps-actor"})
	header := func(sub, role, htx string) http.Header {
		h := http.Header{}
		h.Set("X-Dxos-Acting-Sub", sub)
		h.Set("X-Dxos-Acting-Role", role)
		h.Set("X-Dxos-Acting-Htx", htx)
		return h
	}
	got, ok := readClaims(actor, header("u9", "manager", "ST"))
	if !ok || !got.Actor || got.Sub != "u9" || got.Htx != "ST" || !got.Has("manager") {
		t.Errorf("claims = %+v, %v", got, ok)
	}
	for name, h := range map[string]http.Header{
		"farmer role":     header("u9", "farmer", "ST"),
		"no sub":          header("", "manager", "ST"),
		"bad cooperative": header("u9", "manager", "st"),
		"no headers":      {},
	} {
		if _, ok := readClaims(actor, h); ok {
			t.Errorf("%s: must be refused", name)
		}
	}
	// The same headers next to an ordinary user token change nothing.
	user := userToken("u1", "A", "TC", "farmer")
	got, ok = readClaims(user, header("u9", "manager", "ST"))
	if !ok || got.Actor || got.Sub != "u1" || got.Htx != "TC" || got.Has("manager") {
		t.Errorf("claims = %+v, %v", got, ok)
	}
}
