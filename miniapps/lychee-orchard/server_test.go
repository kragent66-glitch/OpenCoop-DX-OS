// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
)

const testSecret = "test-gateway-secret"

// 10:00 on 1 December 2026 in Vietnam.
var testNow = time.Date(2026, 12, 1, 3, 0, 0, 0, time.UTC)

type fakeAudit struct {
	Op, Subject string
	Details     map[string]any
}

type fakeEvent struct {
	Topic, Subject string
	Payload        map[string]any
}

// fakeCore records what the plugin sends to the core.
type fakeCore struct {
	audits          []fakeAudit
	events          []fakeEvent
	notified        []Notification
	households      []Household
	failHouseholds  error
	failAudit       error
	failEvents      error
	failNotifyUsers bool // Notify fails for a notice to users
	slow            bool // RecordAudit waits until its context ends, like a core that does not answer
}

func (c *fakeCore) RecordAudit(ctx context.Context, _ Caller, op, subject string, details map[string]any) error {
	if c.slow {
		<-ctx.Done()
		return ctx.Err()
	}
	if c.failAudit != nil {
		return c.failAudit
	}
	c.audits = append(c.audits, fakeAudit{op, subject, details})
	return nil
}

func (c *fakeCore) EmitEvent(_ context.Context, _ Caller, topic, subject string, payload map[string]any) error {
	if c.failEvents != nil {
		return c.failEvents
	}
	c.events = append(c.events, fakeEvent{topic, subject, payload})
	return nil
}

func (c *fakeCore) Notify(_ context.Context, _ Caller, n Notification) error {
	if c.failNotifyUsers && len(n.Users) > 0 {
		return errNoCore
	}
	c.notified = append(c.notified, n)
	return nil
}

func (c *fakeCore) Households(context.Context, string, string) ([]Household, error) {
	return c.households, c.failHouseholds
}

func (c *fakeCore) ops() []string {
	var out []string
	for _, a := range c.audits {
		out = append(out, a.Op+" "+a.Subject)
	}
	return out
}

func newTestServer(t *testing.T) (*Server, *fakeStore, *fakeCore) {
	t.Helper()
	store, core := newFakeStore(), &fakeCore{}
	server := NewServer(store, core, Config{Secret: testSecret, Now: func() time.Time { return testNow }})
	return server, store, core
}

// seeded gives a cooperative LN with two blocks (B1 of farmer-1, B2 of nobody), one approved product with 7 days of PHI.
func seeded(t *testing.T) (*Server, *fakeStore, *fakeCore, Product) {
	t.Helper()
	server, store, core := newTestServer(t)
	ctx := context.Background()
	core.households = []Household{{ID: "hh1", Name: "Hộ Một", KeycloakUserID: "farmer-1"}, {ID: "hh2", Name: "Hộ Hai", KeycloakUserID: "farmer-2"}}
	for _, b := range []Block{{Code: "B1", Name: "Vườn 1", HouseholdID: "hh1", HouseholdUserID: "farmer-1", PUC: "VN-PUC-1", GlobalGAP: "GG-1"}, {Code: "B2", Name: "Vườn 2"}} {
		if err := store.SaveBlock(ctx, "LN", b); err != nil {
			t.Fatal(err)
		}
	}
	product, err := store.SaveProduct(ctx, "LN", Product{Name: "Thuốc A", ActiveIngredient: "abc", PhiDays: 7})
	if err != nil {
		t.Fatal(err)
	}
	return server, store, core, product
}

func jwt(claims map[string]any) string {
	payload, _ := json.Marshal(claims)
	return "x." + base64.RawURLEncoding.EncodeToString(payload) + ".y"
}

func userToken(sub, name, htx string, roles ...string) string {
	return "Bearer " + jwt(map[string]any{"sub": sub, "name": name, "htx_code": htx, "realm_access": map[string]any{"roles": roles}})
}

var (
	manager = userToken("m1", "Quản Lý", "LN", "manager")
	officer = userToken("o1", "Cán Bộ", "LN", "officer")
	farmer1 = userToken("farmer-1", "Nông Hộ Một", "LN", "farmer")
	farmer2 = userToken("farmer-2", "Nông Hộ Hai", "LN", "farmer")
)

// do sends a request through the gateway guard; form (nil for none) is sent as a form post.
func do(server *Server, method, path, authorization string, form url.Values, extra ...string) *httptest.ResponseRecorder {
	if form == nil {
		return doRaw(server, method, path, authorization, "", "", extra...)
	}
	return doRaw(server, method, path, authorization, "application/x-www-form-urlencoded", form.Encode(), extra...)
}

// doJSON sends a JSON body ("" for none), as the web does to an action or a check.
func doJSON(server *Server, method, path, authorization, body string, extra ...string) *httptest.ResponseRecorder {
	if body == "" {
		return doRaw(server, method, path, authorization, "", "", extra...)
	}
	return doRaw(server, method, path, authorization, "application/json", body, extra...)
}

func doRaw(server *Server, method, path, authorization, contentType, body string, extra ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("X-Dxos-App-Gateway", testSecret)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if authorization != "" {
		req.Header.Set("Authorization", authorization)
	}
	for i := 0; i+1 < len(extra); i += 2 {
		if extra[i+1] == "" {
			req.Header.Del(extra[i])
		} else {
			req.Header.Set(extra[i], extra[i+1])
		}
	}
	rec := httptest.NewRecorder()
	server.Handler().ServeHTTP(rec, req)
	return rec
}

func mustStatus(t *testing.T, rec *httptest.ResponseRecorder, want int) {
	t.Helper()
	if rec.Code != want {
		t.Fatalf("status = %d, want %d; body: %s", rec.Code, want, rec.Body.String())
	}
}

func contains(t *testing.T, rec *httptest.ResponseRecorder, wants ...string) {
	t.Helper()
	for _, want := range wants {
		if !strings.Contains(rec.Body.String(), want) {
			t.Errorf("the page lacks %q; body: %s", want, rec.Body.String())
		}
	}
}

var errNoCore = errors.New("the core did not answer")

// The handlers log what failed; the tests that make them fail should not print it.
func TestMain(m *testing.M) {
	log.SetOutput(io.Discard)
	os.Exit(m.Run())
}

func TestGatewayGuard(t *testing.T) {
	server, _, _, _ := seeded(t)
	for _, c := range []struct {
		name, method, path string
		extra              []string
		want               int
	}{
		{"healthz needs no header", "GET", "/healthz", []string{"X-Dxos-App-Gateway", ""}, 200},
		{"no gateway header", "GET", "/blocks", []string{"X-Dxos-App-Gateway", ""}, 403},
		{"wrong gateway header", "GET", "/blocks", []string{"X-Dxos-App-Gateway", "guess"}, 403},
		{"a prefix of the secret", "GET", "/blocks", []string{"X-Dxos-App-Gateway", testSecret[:5]}, 403},
		{"the secret and more", "GET", "/blocks", []string{"X-Dxos-App-Gateway", testSecret + "x"}, 403},
		{"right header", "GET", "/blocks", nil, 200},
		{"healthz is GET only", "POST", "/healthz", []string{"X-Dxos-App-Gateway", ""}, 403},
	} {
		if rec := do(server, c.method, c.path, manager, nil, c.extra...); rec.Code != c.want {
			t.Errorf("%s: status %d, want %d", c.name, rec.Code, c.want)
		}
	}
}

func TestEmptySecretRefusesEverythingButHealthz(t *testing.T) {
	server := NewServer(newFakeStore(), &fakeCore{}, Config{Secret: "", Now: func() time.Time { return testNow }})
	for _, header := range []string{"", "anything"} {
		mustStatus(t, do(server, "GET", "/blocks", manager, nil, "X-Dxos-App-Gateway", header), 403)
	}
	mustStatus(t, do(server, "GET", "/healthz", "", nil, "X-Dxos-App-Gateway", ""), 200)
}

func TestTokenAndRoleChecks(t *testing.T) {
	server, _, _, _ := seeded(t)
	for _, path := range []string{"/blocks", "/products", "/sprays", "/lots", "/batches"} {
		mustStatus(t, do(server, "GET", path, "", nil), 401)
		mustStatus(t, do(server, "GET", path, "Bearer not-a-jwt", nil), 401)
	}
	// roles: farmers read blocks and sprays only; the office reads everything.
	for path, allowed := range map[string]map[string]bool{
		"/blocks": {farmer1: true, officer: true, manager: true}, "/sprays": {farmer1: true, officer: true, manager: true},
		"/products": {officer: true, manager: true}, "/lots": {officer: true, manager: true}, "/batches": {officer: true, manager: true},
	} {
		for _, token := range []string{farmer1, officer, manager} {
			want := 403
			if allowed[token] {
				want = 200
			}
			if rec := do(server, "GET", path, token, nil); rec.Code != want {
				t.Errorf("GET %s: status %d, want %d", path, rec.Code, want)
			}
		}
	}
	// an accountant has no role in the plugin; an agent token is no user token
	mustStatus(t, do(server, "GET", "/blocks", userToken("a1", "Kế toán", "LN", "accountant"), nil), 403)
	agent := "Bearer " + jwt(map[string]any{"sub": "ag", "htx_code": "LN", "azp": "dxos-agent-LN", "realm_access": map[string]any{"roles": []string{"agent", "manager"}}})
	mustStatus(t, do(server, "GET", "/blocks", agent, nil), 403)
}

func TestReadClaims(t *testing.T) {
	header := http.Header{}
	claims, ok := readClaims(userToken("u1", "Nguyễn Thị Hoa & Co", "LN", "farmer", "bogus"), header, userRoute)
	if !ok || claims.Sub != "u1" || claims.Htx != "LN" || claims.Name != "Nguyễn Thị Hoa & Co" || len(claims.Roles) != 1 || claims.Actor {
		t.Fatalf("user claims = %+v, %v", claims, ok)
	}
	for _, bad := range []string{"", "Bearer", "Bearer a", "Bearer a.!!.b", userToken("u1", "x", "ln", "farmer"), userToken("", "x", "LN", "farmer")} {
		if _, ok := readClaims(bad, header, userRoute); ok {
			t.Errorf("token %q was accepted", bad)
		}
	}
	actor := "Bearer " + jwt(map[string]any{"sub": "svc", "azp": "dxos-apps-actor"})
	acting := http.Header{}
	acting.Set("X-Dxos-Acting-Sub", "boss")
	acting.Set("X-Dxos-Acting-Role", "manager")
	acting.Set("X-Dxos-Acting-Htx", "LN")
	acting.Set("X-Dxos-Requested-By-Sub", "farmer-1")
	acting.Set("X-Dxos-Requested-By-Name", url.PathEscape("Nguyễn Thị Hoa & Co"))
	acting.Set("X-Dxos-Requested-By-Role", "farmer")
	acting.Set("X-Dxos-Requested-At", "2026-12-01T03:00:00Z")
	claims, ok = readClaims(actor, acting, actorRoute)
	if !ok || !claims.Actor || claims.Sub != "boss" || claims.RequestedBy == nil || claims.RequestedBy.Sub != "farmer-1" || claims.RequestedBy.Name != "Nguyễn Thị Hoa & Co" {
		t.Fatalf("actor claims = %+v, %v", claims, ok)
	}
	acting.Set("X-Dxos-Requested-At", "yesterday")
	if claims, _ = readClaims(actor, acting, actorRoute); claims.RequestedBy != nil {
		t.Error("a bad Requested-At was accepted")
	}
	acting.Set("X-Dxos-Acting-Role", "farmer")
	if _, ok := readClaims(actor, acting, actorRoute); ok {
		t.Error("a farmer approved an action")
	}
	if _, ok := readClaims(actor, acting, checkRoute); !ok {
		t.Error("a check asked on behalf of a farmer was refused")
	}
	agentToken := "Bearer " + jwt(map[string]any{"sub": "ag", "htx_code": "LN", "azp": "dxos-agent-LN", "realm_access": map[string]any{"roles": []string{"agent"}}})
	if c, ok := readClaims(agentToken, header, agentRoute); !ok || !c.Agent {
		t.Errorf("agent claims = %+v, %v", c, ok)
	}
}

func TestPagesRenderWithAndWithoutDataAndNeverCarryScript(t *testing.T) {
	empty, _, _ := newTestServer(t)
	full, store, _, product := seeded(t)
	ctx := context.Background()
	if _, err := store.RecordLot(ctx, "LN", LotInput{BlockCode: "B1", HarvestedOn: "2026-12-01", QuantityKg: 120, Source: "form"}, "2026-12-01", nil); err != nil {
		t.Fatal(err)
	}
	spray, err := store.RecordSpray(ctx, "LN", SprayInput{BlockCode: "B1", SprayedOn: "2026-12-01", ProductID: product.ID, DoseAmount: 5, DoseUnit: "ML_PER_16L", Tanks: 2}, "2026-12-01", nil)
	if err != nil || len(spray.Breached) != 1 {
		t.Fatalf("spray = %+v, %v", spray, err)
	}
	batch, _ := store.CreateBatch(ctx, "LN", BatchInput{Market: "US"}, "2026-12-01")
	for _, server := range []*Server{empty, full} {
		for _, path := range []string{"/blocks", "/products", "/sprays", "/lots", "/batches", "/batches/" + batch.Code, "/blocks?theme=dark"} {
			if server == empty && strings.HasPrefix(path, "/batches/") {
				continue
			}
			rec := do(server, "GET", path, manager, nil)
			mustStatus(t, rec, 200)
			if strings.Contains(strings.ToLower(rec.Body.String()), "<script") {
				t.Errorf("%s carries a script", path)
			}
			if rec.Header().Get("Content-Security-Policy") != "script-src 'none'" {
				t.Errorf("%s: CSP = %q", path, rec.Header().Get("Content-Security-Policy"))
			}
			if !strings.Contains(rec.Body.String(), "<h1>") {
				t.Errorf("%s has no heading", path)
			}
		}
	}
	rec := do(full, "GET", "/lots", manager, nil)
	contains(t, rec, "Vi phạm thời gian cách ly", "B1-261201-1")
	contains(t, do(full, "GET", "/blocks", manager, nil), "Hộ Một", "(còn cách ly)", "08/12/2026")
	contains(t, do(full, "GET", "/batches/"+batch.Code, manager, nil), "Hồ sơ chiếu xạ", "Hoa Kỳ")
	mustStatus(t, do(full, "GET", "/batches/LN-XK-20261201-9", manager, nil), 404)
	mustStatus(t, do(full, "GET", "/batches/not-a-code", manager, nil), 404)
	// the dark theme is kept in links and forms
	contains(t, do(full, "GET", "/blocks?theme=dark", manager, nil), "theme=dark")
}
