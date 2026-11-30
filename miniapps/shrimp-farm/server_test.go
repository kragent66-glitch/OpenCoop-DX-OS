// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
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
	got, ok := readClaims(actor, header("u9", "manager", "ST"), actorRoute)
	if !ok || !got.Actor || got.Sub != "u9" || got.Htx != "ST" || !got.Has("manager") {
		t.Errorf("claims = %+v, %v", got, ok)
	}
	for name, h := range map[string]http.Header{
		"farmer role":     header("u9", "farmer", "ST"),
		"no sub":          header("", "manager", "ST"),
		"bad cooperative": header("u9", "manager", "st"),
		"no headers":      {},
	} {
		if _, ok := readClaims(actor, h, actorRoute); ok {
			t.Errorf("%s: must be refused", name)
		}
	}
	// The same headers next to an ordinary user token change nothing.
	user := userToken("u1", "A", "TC", "farmer")
	got, ok = readClaims(user, header("u9", "manager", "ST"), userRoute)
	if !ok || got.Actor || got.Sub != "u1" || got.Htx != "TC" || got.Has("manager") {
		t.Errorf("claims = %+v, %v", got, ok)
	}
}

// The agent's token and the actor's token are not interchangeable with a person's token: each is accepted on its own route only.
func TestTokensAreAcceptedOnTheirOwnRouteOnly(t *testing.T) {
	server, store, _ := newTestServer(t)
	store.ponds["ST"] = map[string]Pond{"A1": {Code: "A1", Name: "Ao 1", Active: true}}
	acting := []string{"X-Dxos-Acting-Sub", "u9", "X-Dxos-Acting-Role", "manager", "X-Dxos-Acting-Htx", "ST"}
	agentAndManager := userToken("a1", "", "ST", "agent", "manager") // a token that claims both: still the agent's
	pondForm := url.Values{"code": {"A2"}, "name": {"Ao 2"}, "area_m2": {"1"}}
	for _, path := range []string{"/ponds", "/feedings", "/harvests", "/dashboards/overview", "/ponds/A1"} {
		mustStatus(t, do(server, "GET", path, actorToken, nil, acting...), http.StatusForbidden) // the executor's token
		mustStatus(t, do(server, "GET", path, agentAndManager, nil), http.StatusForbidden)
	}
	mustStatus(t, do(server, "POST", "/ponds", actorToken, pondForm, acting...), http.StatusForbidden)
	mustStatus(t, do(server, "POST", "/ponds", agentAndManager, pondForm), http.StatusForbidden)
	if len(store.ponds["ST"]) != 1 {
		t.Error("a pond was written by a token that is not a person's")
	}
	// The worker route is for the agent only: not the executor, not a person.
	mustStatus(t, do(server, "GET", "/agent/pond-watch", actorToken, nil, acting...), http.StatusForbidden)
	mustStatus(t, do(server, "GET", "/agent/pond-watch", managerST, nil), http.StatusForbidden)
	// The action route is for the executor only: not the agent, not a person.
	mustStatus(t, actionRequest(server, `{"pond_code":"A1"}`, "manager", "ST"), http.StatusOK)
	mustStatus(t, doBody(server, "POST", "/agent/actions/notify-low-oxygen", agentST, "application/json", `{"pond_code":"A1"}`), http.StatusForbidden)
	direct := doBody(server, "POST", "/agent/actions/notify-low-oxygen", managerST, "application/json", `{"pond_code":"A1"}`)
	mustStatus(t, direct, http.StatusForbidden)
	contains(t, direct, "message_vi") // the web shows this text on the proposal
}

// requestedHeaders is what the web sends for a draft, with the name percent-encoded like encodeURIComponent.
func requestedHeaders(name string) http.Header {
	h := http.Header{}
	h.Set("X-Dxos-Acting-Sub", "u9")
	h.Set("X-Dxos-Acting-Role", "manager")
	h.Set("X-Dxos-Acting-Htx", "ST")
	h.Set("X-Dxos-Requested-By-Sub", "kc-farmer")
	h.Set("X-Dxos-Requested-By-Name", strings.ReplaceAll(url.QueryEscape(name), "+", "%20"))
	h.Set("X-Dxos-Requested-By-Role", "farmer")
	h.Set("X-Dxos-Requested-At", "2026-12-01T03:04:05.000Z")
	return h
}

func TestReadClaimsTakesTheRequesterFromTheFourHeaders(t *testing.T) {
	actor := "Bearer " + jwt(map[string]any{"sub": "svc", "azp": "dxos-apps-actor"})
	for _, name := range []string{"Nguyễn Thị Hoa & Co", "Thức ăn số 2 & 3/4", "a+b c%d"} {
		got, ok := readClaims(actor, requestedHeaders(name), actorRoute)
		want := RequestedBy{Sub: "kc-farmer", Name: name, Role: "farmer", At: "2026-12-01T03:04:05.000Z"}
		if !ok || got.RequestedBy == nil || *got.RequestedBy != want || got.Sub != "u9" {
			t.Errorf("%q: claims = %+v, %v", name, got, ok)
		}
	}
	got, ok := readClaims(actor, requestedHeaders("Hoa"), checkRoute)
	if !ok || got.RequestedBy == nil || got.RequestedBy.Name != "Hoa" {
		t.Errorf("check route: claims = %+v, %v", got, ok)
	}
}

func TestRequesterNeedsAllFourValidHeaders(t *testing.T) {
	actor := "Bearer " + jwt(map[string]any{"sub": "svc", "azp": "dxos-apps-actor"})
	const sub, name, role, at = "X-Dxos-Requested-By-Sub", "X-Dxos-Requested-By-Name", "X-Dxos-Requested-By-Role", "X-Dxos-Requested-At"
	for _, tc := range []struct{ header, value string }{ // an empty value deletes the header
		{sub, ""}, {name, ""}, {role, ""}, {at, ""},
		{sub, strings.Repeat("s", 129)}, {name, strings.Repeat("x", 201)}, {name, "%FF%FE"}, {name, "%zz"},
		{role, "agent"}, {role, "admin"}, {at, "2026-12-01T03:04:05+07:00"}, {at, "2026-12-01 03:04:05"}, {at, "2026-13-45T03:04:05Z"},
	} {
		h := requestedHeaders("Hoa")
		if tc.value == "" {
			h.Del(tc.header)
		} else {
			h.Set(tc.header, tc.value)
		}
		got, ok := readClaims(actor, h, actorRoute)
		if !ok || got.RequestedBy != nil || got.Sub != "u9" { // the approver still acts; the requester is unknown
			t.Errorf("%s=%.20q: claims = %+v, %v", tc.header, tc.value, got, ok)
		}
	}
	h := requestedHeaders(strings.Repeat("x", 200))
	h.Set(sub, strings.Repeat("s", 128))
	if got, ok := readClaims(actor, h, actorRoute); !ok || got.RequestedBy == nil {
		t.Errorf("the limits themselves must pass: %+v, %v", got, ok)
	}
}

func TestRequesterIsIgnoredNextToAUserOrAgentToken(t *testing.T) {
	for name, token := range map[string]string{
		"user":  userToken("u1", "A", "ST", "manager"),
		"agent": "Bearer " + jwt(map[string]any{"sub": "a", "htx_code": "ST", "azp": "dxos-agent-ST", "realm_access": map[string]any{"roles": []string{"agent"}}}),
		"web":   "Bearer " + jwt(map[string]any{"sub": "u1", "htx_code": "ST", "azp": "dxos-web", "realm_access": map[string]any{"roles": []string{"manager"}}}),
	} {
		got, ok := readClaims(token, requestedHeaders("Hoa"), userRoute)
		if !ok || got.RequestedBy != nil || got.Actor || got.Sub == "u9" {
			t.Errorf("%s: claims = %+v, %v", name, got, ok)
		}
	}
}

func TestAFarmerMayActOnlyOnACheckRoute(t *testing.T) {
	actor := "Bearer " + jwt(map[string]any{"sub": "svc", "azp": "dxos-apps-actor"})
	farmer := requestedHeaders("Hoa")
	farmer.Set("X-Dxos-Acting-Role", "farmer")
	if _, ok := readClaims(actor, farmer, actorRoute); ok {
		t.Error("a farmer must not act on an action route")
	}
	if _, ok := readClaims(actor, farmer, userRoute); ok {
		t.Error("a farmer must not act on a user route")
	}
	got, ok := readClaims(actor, farmer, checkRoute)
	if !ok || !got.Actor || !got.Has("farmer") || got.Sub != "u9" {
		t.Errorf("check route: claims = %+v, %v", got, ok)
	}
	for _, role := range []string{"accountant", "officer", "manager"} {
		farmer.Set("X-Dxos-Acting-Role", role)
		if got, ok := readClaims(actor, farmer, checkRoute); !ok || !got.Has(role) {
			t.Errorf("%s on a check route: %+v, %v", role, got, ok)
		}
	}
	for _, role := range []string{"agent", ""} {
		farmer.Set("X-Dxos-Acting-Role", role)
		if _, ok := readClaims(actor, farmer, checkRoute); ok {
			t.Errorf("role %q is not a manifest role", role)
		}
	}
}

// A check route takes the actor's token only: neither a person's nor the agent's.
func TestCheckRouteIsForTheActorTokenOnly(t *testing.T) {
	server, _, _ := newTestServer(t)
	handler := server.protected(checkRoute, []string{"farmer", "officer", "accountant", "manager"}, func(w http.ResponseWriter, _ *http.Request, c Claims) {
		_, _ = w.Write([]byte(c.Sub))
	})
	send := func(token string, h http.Header) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", "/agent/checks/pond_active", nil)
		req.Header.Set("Authorization", token)
		for k, v := range h {
			req.Header[k] = v
		}
		rec := httptest.NewRecorder()
		handler(rec, req)
		return rec
	}
	farmer := requestedHeaders("Hoa")
	farmer.Set("X-Dxos-Acting-Role", "farmer")
	if rec := send(actorToken, farmer); rec.Code != 200 || rec.Body.String() != "u9" {
		t.Errorf("actor token with a farmer: %d %s", rec.Code, rec.Body.String())
	}
	mustStatus(t, send(userToken("u1", "A", "ST", "manager"), nil), http.StatusForbidden)
	mustStatus(t, send(userToken("a1", "", "ST", "agent"), nil), http.StatusForbidden)
	mustStatus(t, send(actorToken, nil), http.StatusUnauthorized)
}
