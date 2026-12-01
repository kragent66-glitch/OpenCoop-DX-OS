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
	cases := []struct {
		name   string
		method string
		path   string
		extra  []string
		want   int
	}{
		{"healthz needs no header", "GET", "/healthz", []string{"X-Dxos-App-Gateway", ""}, 200},
		{"no gateway header", "GET", "/field/orchards", []string{"X-Dxos-App-Gateway", ""}, 403},
		{"wrong gateway header", "GET", "/field/orchards", []string{"X-Dxos-App-Gateway", "guess"}, 403},
		{"a prefix of the secret", "GET", "/field/orchards", []string{"X-Dxos-App-Gateway", testSecret[:5]}, 403},
		{"the secret and more", "GET", "/field/orchards", []string{"X-Dxos-App-Gateway", testSecret + "x"}, 403},
		{"right header", "GET", "/field/orchards", nil, 200},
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
		if rec := do(server, "GET", "/field/orchards", manager, nil, "X-Dxos-App-Gateway", header); rec.Code != 403 {
			t.Errorf("header %q: status %d, want 403", header, rec.Code)
		}
	}
	if rec := do(server, "GET", "/healthz", "", nil, "X-Dxos-App-Gateway", ""); rec.Code != 200 {
		t.Errorf("healthz: %d", rec.Code)
	}
}

func TestProtectedRoutesNeedAToken(t *testing.T) {
	server, _, _ := newTestServer(t)
	for _, path := range []string{"/field/orchards", "/manage/markets", "/manage/codes", "/dashboards/overview"} {
		mustStatus(t, do(server, "GET", path, "", nil), http.StatusUnauthorized)
	}
	mustStatus(t, do(server, "GET", "/field/orchards", "Bearer not-a-jwt", nil), http.StatusUnauthorized)
	for _, htx := range []string{"", "bt", "B T", "BT/../TC", "A234567890123456789012"} {
		mustStatus(t, do(server, "GET", "/field/orchards", userToken("u", "U", htx, "manager"), nil), http.StatusUnauthorized)
	}
}

func TestRolesOfEachArea(t *testing.T) {
	server, _, _ := newTestServer(t)
	accountant := userToken("a1", "Kế toán", "BT", "accountant")
	cases := []struct {
		token string
		path  string
		want  int
	}{
		{farmer, "/field/orchards", 200},
		{farmer, "/manage/markets", 403},
		{farmer, "/manage/codes", 403},
		{farmer, "/dashboards/overview", 403},
		{officer, "/manage/markets", 200},
		{officer, "/manage/codes", 200},
		{manager, "/dashboards/overview", 200},
		{accountant, "/field/orchards", 403},
	}
	for _, c := range cases {
		if rec := do(server, "GET", c.path, c.token, nil); rec.Code != c.want {
			t.Errorf("%s: status %d, want %d", c.path, rec.Code, c.want)
		}
	}
	// A farmer cannot post to the office forms either.
	mustStatus(t, do(server, "POST", "/manage/orchards", farmer, map[string][]string{"code": {"A"}}), http.StatusForbidden)
}

func TestAgentAndActorTokensAreRefusedOnPages(t *testing.T) {
	server, _, _ := newTestServer(t)
	agent := "Bearer " + jwt(map[string]any{"sub": "svc", "htx_code": "BT", "azp": "dxos-agent-BT", "realm_access": map[string]any{"roles": []string{"agent", "manager"}}})
	actor := "Bearer " + jwt(map[string]any{"sub": "svc", "azp": "dxos-apps-actor"})
	mustStatus(t, do(server, "GET", "/field/orchards", agent, nil), http.StatusForbidden)
	mustStatus(t, do(server, "GET", "/field/orchards", actor, nil, "X-Dxos-Acting-Sub", "m1", "X-Dxos-Acting-Role", "manager", "X-Dxos-Acting-Htx", "BT"), http.StatusForbidden)
}

func TestPagesForbidScripts(t *testing.T) {
	server, _, _ := newTestServer(t)
	rec := do(server, "GET", "/field/orchards", manager, nil)
	if got := rec.Header().Get("Content-Security-Policy"); got != "script-src 'none'" {
		t.Errorf("CSP = %q", got)
	}
	mustNotContain(t, rec, "<script")
}

func TestThemeIsKeptInLinksAndRedirects(t *testing.T) {
	server, _, _ := newTestServer(t)
	rec := do(server, "POST", "/manage/markets?theme=dark", manager, map[string][]string{"code": {"VN"}, "name_vi": {"Nội địa"}, "active": {"on"}})
	mustStatus(t, rec, http.StatusSeeOther)
	if got := rec.Header().Get("Location"); got != "/apps/dragon-fruit/manage/markets?theme=dark" {
		t.Errorf("redirect = %q", got)
	}
	mustContain(t, do(server, "GET", "/manage/markets?theme=dark", manager, nil), `data-theme="dark"`)
}

func TestParsePublicBase(t *testing.T) {
	for raw, want := range map[string]string{"": "", "https://a.example.org": "https://a.example.org", "http://a:3000/": "http://a:3000"} {
		if got, err := parsePublicBase(raw); err != nil || got != want {
			t.Errorf("%q: %q, %v", raw, got, err)
		}
	}
	for _, bad := range []string{"ftp://a", "https://a/path", "https://u@a", "https://a?x=1", "a.example.org"} {
		if _, err := parsePublicBase(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestRunRefusesUnknownCommands(t *testing.T) {
	if err := run([]string{"nope"}); err == nil || err.Error() != usage {
		t.Errorf("err = %v", err)
	}
}
