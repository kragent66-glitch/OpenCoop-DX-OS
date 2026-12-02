// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime/multipart"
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
	Who         Caller
}

type fakeEvent struct {
	Topic, Subject string
	Payload        map[string]any
	Who            Caller
}

type fakeFile struct {
	Status, ContentType string
	Content             []byte
}

type fakeUpload struct{ Filename, ContentType string }

// fakeCore records what the plugin sends to the core.
type fakeCore struct {
	audits         []fakeAudit
	events         []fakeEvent
	uploads        []fakeUpload
	fileCallers    []Caller // who each file call was made as
	files          map[string]fakeFile
	households     []Household
	failHouseholds error
	failAudit      error
	failAuditOp    string // when set, only this operation fails
	failEvents     error
	failUpload     error
	failFiles      error // FileStatus fails with it
	slow           bool  // RecordAudit waits until its context ends, like a core that does not answer
}

func (c *fakeCore) RecordAudit(ctx context.Context, who Caller, op, subject string, details map[string]any) error {
	if c.slow {
		<-ctx.Done()
		return ctx.Err()
	}
	if c.failAudit != nil && (c.failAuditOp == "" || c.failAuditOp == op) {
		return c.failAudit
	}
	c.audits = append(c.audits, fakeAudit{op, subject, details, who})
	return nil
}

func (c *fakeCore) EmitEvent(_ context.Context, who Caller, topic, subject string, payload map[string]any) error {
	if c.failEvents != nil {
		return c.failEvents
	}
	c.events = append(c.events, fakeEvent{topic, subject, payload, who})
	return nil
}

func (c *fakeCore) Notify(context.Context, Caller, Notification) error { return nil }

func (c *fakeCore) Households(context.Context, string, string) ([]Household, error) {
	return c.households, c.failHouseholds
}

func (c *fakeCore) UploadFile(_ context.Context, who Caller, filename, contentType string, content []byte) (string, error) {
	c.fileCallers = append(c.fileCallers, who)
	if c.failUpload != nil {
		return "", c.failUpload
	}
	if c.files == nil {
		c.files = map[string]fakeFile{}
	}
	key := "MX/files/" + string(rune('a'+len(c.uploads))) + "-" + filename
	c.uploads = append(c.uploads, fakeUpload{filename, contentType})
	c.files[key] = fakeFile{Status: "pending", ContentType: contentType, Content: content}
	return key, nil
}

func (c *fakeCore) FileStatus(_ context.Context, who Caller, key string) (string, error) {
	c.fileCallers = append(c.fileCallers, who)
	if c.failFiles != nil {
		return "", c.failFiles
	}
	f, ok := c.files[key]
	if !ok {
		return "", errNoCore
	}
	return f.Status, nil
}

func (c *fakeCore) FileContent(_ context.Context, who Caller, key string) ([]byte, string, error) {
	c.fileCallers = append(c.fileCallers, who)
	f, ok := c.files[key]
	if !ok {
		return nil, "", errNoCore
	}
	if f.Status != "clean" {
		return nil, "", &CoreError{Status: 409, Code: "FILE_NOT_CLEAN"}
	}
	return f.Content, f.ContentType, nil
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

// seeded gives a cooperative MX with three AWD plots (R1 of farmer-1, R2 of nobody, R3 of farmer-2), the open season DX2627
// (window 2026-11-01 to 2026-12-15) and a planting of R1 sown on 2026-11-21 for 95 days.
func seeded(t *testing.T) (*Server, *fakeStore, *fakeCore) {
	t.Helper()
	server, store, core := newTestServer(t)
	ctx := context.Background()
	core.households = []Household{{ID: "hh1", Name: "Hộ Một", KeycloakUserID: "farmer-1"}, {ID: "hh2", Name: "Hộ Hai", KeycloakUserID: "farmer-2"}}
	for _, p := range []Plot{
		{Code: "R1", Name: "Ruộng 1", HouseholdID: "hh1", HouseholdUserID: "farmer-1", AreaM2: 3600, AWDEnrolled: true, Rotation: "RICE_ONLY"},
		{Code: "R2", Name: "Ruộng 2", AWDEnrolled: true, Rotation: "RICE_ONLY"},
		{Code: "R3", Name: "Ruộng 3", HouseholdID: "hh2", HouseholdUserID: "farmer-2", AWDEnrolled: true, Rotation: "RICE_SHRIMP", ShrimpPondCode: "A1"},
	} {
		if err := store.SavePlot(ctx, "MX", p); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.SaveSeason(ctx, "MX", Season{Code: "DX2627", Name: "Đông Xuân 2026–2027", SowFrom: "2026-11-01", SowTo: "2026-12-15"}); err != nil {
		t.Fatal(err)
	}
	if err := store.AddPlanting(ctx, "MX", Planting{SeasonCode: "DX2627", PlotCode: "R1", Variety: "ST25", DurationDays: 95, SowedOn: "2026-11-21"}, "2026-12-01", "o1", "Cán Bộ"); err != nil {
		t.Fatal(err)
	}
	return server, store, core
}

func jwt(claims map[string]any) string {
	payload, _ := json.Marshal(claims)
	return "x." + base64.RawURLEncoding.EncodeToString(payload) + ".y"
}

func userToken(sub, name, htx string, roles ...string) string {
	return "Bearer " + jwt(map[string]any{"sub": sub, "name": name, "htx_code": htx, "realm_access": map[string]any{"roles": roles}})
}

var (
	manager = userToken("m1", "Quản Lý", "MX", "manager")
	officer = userToken("o1", "Cán Bộ", "MX", "officer")
	farmer1 = userToken("farmer-1", "Nông Hộ Một", "MX", "farmer")
	farmer2 = userToken("farmer-2", "Nông Hộ Hai", "MX", "farmer")
	other   = userToken("m9", "Quản Lý Khác", "ZZ", "manager") // a manager of another cooperative
)

// do sends a request through the gateway guard; form (nil for none) is sent as a form post.
func do(server *Server, method, path, authorization string, form url.Values, extra ...string) *httptest.ResponseRecorder {
	if form == nil {
		return doRaw(server, method, path, authorization, "", "", extra...)
	}
	return doRaw(server, method, path, authorization, "application/x-www-form-urlencoded", form.Encode(), extra...)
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

// doMultipart posts the fields and, when photo is not nil, one file part named "photo".
func doMultipart(server *Server, path, authorization string, fields map[string]string, photoName string, photo []byte) *httptest.ResponseRecorder {
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	for name, value := range fields {
		_ = writer.WriteField(name, value)
	}
	if photo != nil {
		part, _ := writer.CreateFormFile("photo", photoName)
		_, _ = part.Write(photo)
	}
	_ = writer.Close()
	return doRaw(server, "POST", path, authorization, writer.FormDataContentType(), body.String())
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
	server, _, _ := seeded(t)
	for _, c := range []struct {
		name, method, path string
		extra              []string
		want               int
	}{
		{"healthz needs no header", "GET", "/healthz", []string{"X-Dxos-App-Gateway", ""}, 200},
		{"no gateway header", "GET", "/plots", []string{"X-Dxos-App-Gateway", ""}, 403},
		{"wrong gateway header", "GET", "/plots", []string{"X-Dxos-App-Gateway", "guess"}, 403},
		{"a prefix of the secret", "GET", "/plots", []string{"X-Dxos-App-Gateway", testSecret[:5]}, 403},
		{"the secret and more", "GET", "/plots", []string{"X-Dxos-App-Gateway", testSecret + "x"}, 403},
		{"right header", "GET", "/plots", nil, 200},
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
		mustStatus(t, do(server, "GET", "/plots", manager, nil, "X-Dxos-App-Gateway", header), 403)
	}
	mustStatus(t, do(server, "GET", "/healthz", "", nil, "X-Dxos-App-Gateway", ""), 200)
}

func TestTokenAndRoleChecks(t *testing.T) {
	server, _, _ := seeded(t)
	for _, path := range []string{"/plots", "/seasons", "/seasons/DX2627", "/inputs", "/water", "/lots"} {
		mustStatus(t, do(server, "GET", path, "", nil), 401)
		mustStatus(t, do(server, "GET", path, "Bearer not-a-jwt", nil), 401)
	}
	// farmers read plots, seasons, inputs and water; the lots page is the office's.
	for path, farmerSees := range map[string]bool{"/plots": true, "/seasons": true, "/seasons/DX2627": true, "/inputs": true, "/water": true, "/lots": false} {
		for _, token := range []string{farmer1, officer, manager} {
			want := 200
			if token == farmer1 && !farmerSees {
				want = 403
			}
			if rec := do(server, "GET", path, token, nil); rec.Code != want {
				t.Errorf("GET %s: status %d, want %d", path, rec.Code, want)
			}
		}
	}
	// a farmer writes plots, seasons, plantings, stages and lots: never
	for _, c := range []struct{ path string }{{"/plots"}, {"/plots/R1/deactivate"}, {"/seasons"}, {"/seasons/DX2627/plantings"}, {"/seasons/DX2627/stages"}, {"/seasons/DX2627/close"}, {"/lots"}} {
		mustStatus(t, do(server, "POST", c.path, farmer1, url.Values{"code": {"X"}}), 403)
	}
	// an accountant has no role in the plugin; an agent token is no user token
	mustStatus(t, do(server, "GET", "/plots", userToken("a1", "Kế toán", "MX", "accountant"), nil), 403)
	agent := "Bearer " + jwt(map[string]any{"sub": "ag", "htx_code": "MX", "azp": "dxos-agent-MX", "realm_access": map[string]any{"roles": []string{"agent", "manager"}}})
	mustStatus(t, do(server, "GET", "/plots", agent, nil), 403)
}

func TestReadClaims(t *testing.T) {
	header := http.Header{}
	claims, ok := readClaims(userToken("u1", "Nguyễn Thị Hoa & Co", "MX", "farmer", "bogus"), header, userRoute)
	if !ok || claims.Sub != "u1" || claims.Htx != "MX" || claims.Name != "Nguyễn Thị Hoa & Co" || len(claims.Roles) != 1 || claims.Actor {
		t.Fatalf("user claims = %+v, %v", claims, ok)
	}
	for _, bad := range []string{"", "Bearer", "Bearer a", "Bearer a.!!.b", userToken("u1", "x", "mx", "farmer"), userToken("", "x", "MX", "farmer")} {
		if _, ok := readClaims(bad, header, userRoute); ok {
			t.Errorf("token %q was accepted", bad)
		}
	}
	actor := "Bearer " + jwt(map[string]any{"sub": "svc", "azp": "dxos-apps-actor"})
	acting := http.Header{}
	acting.Set("X-Dxos-Acting-Sub", "boss")
	acting.Set("X-Dxos-Acting-Role", "manager")
	acting.Set("X-Dxos-Acting-Htx", "MX")
	acting.Set("X-Dxos-Requested-By-Sub", "farmer-1")
	acting.Set("X-Dxos-Requested-By-Name", url.PathEscape("Nguyễn Thị Hoa & Co")) // the web sends encodeURIComponent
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
}

func TestPagesRenderWithAndWithoutDataAndNeverCarryScript(t *testing.T) {
	empty, _, _ := newTestServer(t)
	full, store, _ := seeded(t)
	ctx := context.Background()
	if _, err := store.AddReading(ctx, "MX", ReadingInput{PlotCode: "R1", MeasuredOn: "2026-12-01", LevelCm: -12, Source: "form", RecordedBySub: "o1", RecordedByName: "Cán Bộ"}, "2026-12-01", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AddLot(ctx, "MX", LotInput{SeasonCode: "DX2627", PlotCode: "R1", HarvestedOn: "2026-12-01", WeightKg: 4200, RecordedBySub: "o1", RecordedByName: "Cán Bộ"}, "2026-12-01", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AddInput(ctx, "MX", InputInput{SeasonCode: "DX2627", PlotCode: "R1", AppliedOn: "2026-12-01", Kind: "FERTILIZER", Product: "NPK 16-16-8", Unit: "kg", Amount: 25, RecordedBySub: "o1", RecordedByName: "Cán Bộ"}, "2026-12-01"); err != nil {
		t.Fatal(err)
	}
	for _, server := range []*Server{empty, full} {
		for _, path := range []string{"/plots", "/seasons", "/inputs", "/water", "/lots", "/plots?theme=dark"} {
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
	rec := do(full, "GET", "/seasons/DX2627", manager, nil)
	mustStatus(t, rec, 200)
	contains(t, rec, "Đông Xuân", "R1", "Gieo sạ", "Thu hoạch", "24/02/2027")
	contains(t, do(full, "GET", "/lots", manager, nil), "R1-261201-1", "4.200")
	contains(t, do(full, "GET", "/inputs", manager, nil), "NPK 16-16-8", "Phân bón")
	contains(t, do(full, "GET", "/water", manager, nil), "-12")
	mustStatus(t, do(full, "GET", "/seasons/NOPE", manager, nil), 404)
	mustStatus(t, do(full, "GET", "/seasons/bad%20code", manager, nil), 404)
	// the dark theme is kept in links and forms
	contains(t, do(full, "GET", "/plots?theme=dark", manager, nil), "theme=dark")
}

// Review Focus 3: 17:30 UTC on 1 December is already 2 December in Vietnam; every window of every form moves with it.
func TestTheRoutesUseTheVietnamDay(t *testing.T) {
	server, store, _ := seeded(t)
	late := time.Date(2026, 12, 1, 17, 30, 0, 0, time.UTC)
	server.cfg.Now = func() time.Time { return late }
	// water: [2026-11-29, 2026-12-02]
	mustStatus(t, do(server, "POST", "/water", manager, url.Values{"plot_code": {"R1"}, "measured_on": {"2026-12-02"}, "level_cm": {"-5"}}), 303)
	mustStatus(t, do(server, "POST", "/water", manager, url.Values{"plot_code": {"R2"}, "measured_on": {"2026-11-28"}, "level_cm": {"-5"}}), 400)
	mustStatus(t, do(server, "POST", "/water", manager, url.Values{"plot_code": {"R2"}, "measured_on": {"2026-11-29"}, "level_cm": {"-5"}}), 303)
	// the lot window starts on 2026-11-25
	lot := url.Values{"season_code": {"DX2627"}, "plot_code": {"R1"}, "weight_kg": {"100"}}
	lot.Set("harvested_on", "2026-11-24")
	mustStatus(t, do(server, "POST", "/lots", manager, lot), 400)
	lot.Set("harvested_on", "2026-12-02")
	mustStatus(t, do(server, "POST", "/lots", manager, lot), 303)
	// the readings list counts its days from the same day
	list, _ := store.Readings(context.Background(), "MX", "R1", 1, "2026-12-02")
	if len(list) != 1 {
		t.Errorf("readings = %d", len(list))
	}
	contains(t, do(server, "GET", "/water", manager, nil), "02/12/2026")
}

// A user of another cooperative sees and changes nothing of this one: every query is filtered by the cooperative of the token.
func TestAnotherCooperativeSeesAndChangesNothing(t *testing.T) {
	server, store, core := seeded(t)
	for _, path := range []string{"/plots", "/seasons", "/inputs", "/water", "/lots"} {
		rec := do(server, "GET", path, other, nil)
		mustStatus(t, rec, 200)
		for _, secret := range []string{"R1", "Ruộng 1", "DX2627", "2026–2027"} {
			if strings.Contains(rec.Body.String(), secret) {
				t.Errorf("%s of another cooperative shows %q", path, secret)
			}
		}
	}
	mustStatus(t, do(server, "GET", "/seasons/DX2627", other, nil), 404)
	// writes on its codes fail and write nothing
	mustStatus(t, do(server, "POST", "/water", other, url.Values{"plot_code": {"R1"}, "measured_on": {"2026-12-01"}, "level_cm": {"-5"}}), 400)
	mustStatus(t, do(server, "POST", "/inputs", other, url.Values{"season_code": {"DX2627"}, "plot_code": {"R1"}, "applied_on": {"2026-12-01"}, "kind": {"SEED"}, "product": {"x"}, "unit": {"kg"}, "amount": {"1"}}), 400)
	mustStatus(t, do(server, "POST", "/lots", other, url.Values{"season_code": {"DX2627"}, "plot_code": {"R1"}, "harvested_on": {"2026-12-01"}, "weight_kg": {"1"}}), 400)
	mustStatus(t, do(server, "POST", "/seasons/DX2627/close", other, url.Values{}), 404)
	mustStatus(t, do(server, "POST", "/plots/R1/deactivate", other, url.Values{}), 404)
	ctx := context.Background()
	if list, _ := store.Readings(ctx, "MX", "", 14, "2026-12-01"); len(list) != 0 {
		t.Error("a reading was written in the other cooperative's plot")
	}
	if lots, _ := store.Lots(ctx, "MX", 10); len(lots) != 0 {
		t.Error("a lot was written")
	}
	if s, _, _, _, _ := store.Season(ctx, "MX", "DX2627"); s.Status != "OPEN" {
		t.Error("the season was closed from another cooperative")
	}
	if p, _, _ := store.Plot(ctx, "MX", "R1"); !p.Active {
		t.Error("the plot was stopped from another cooperative")
	}
	if len(core.audits) != 0 || len(core.events) != 0 {
		t.Errorf("the core heard of it: %v %v", core.audits, core.events)
	}
}

func contains2(body, want string) bool { return strings.Contains(body, want) }

// The photo upload uses PUT /files/content, which the core has had since 1.38.0: the manifest must not promise an older core.
func TestManifestFloorCoversTheFilesRoute(t *testing.T) {
	data, err := os.ReadFile("app.yaml")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), `core: ">=1.45.0"`) || strings.Contains(string(data), `">=1.36.0"`) {
		t.Error("app.yaml must require core >=1.45.0")
	}
}

// The audit entries and the events are written in app mode (the cooperative from the verified claims, the app's own key), as
// dragon-fruit does. In user mode the web accepts only a token of its own client (azp nextjs-web) and answers 401 to a token of any
// other client, so the write would depend on which client the caller signed in with. The person is named by id in the details.
func TestAuditAndEventsAreWrittenInAppMode(t *testing.T) {
	server, _, core := seeded(t)
	appMode := func(what string, who Caller) {
		t.Helper()
		if who.Htx != "MX" || who.Authorization != "" {
			t.Errorf("%s: the core was called as %+v, want app mode for MX", what, who)
		}
	}
	mustStatus(t, do(server, "POST", "/water", officer, waterForm("R1", "2026-12-01", "-5")), 303)
	mustStatus(t, do(server, "POST", "/lots", officer, lotForm("2026-12-01", "100")), 303)
	mustStatus(t, do(server, "POST", "/plots", officer, plotForm("R1", url.Values{"household_id": {"hh2"}, "awd_enrolled": {"on"}})), 303)
	want := []string{"AWD_RECORDED", "RICE_LOT_RECORDED", "PLOT_HOUSEHOLD_CHANGED"}
	if len(core.audits) != len(want) {
		t.Fatalf("audits = %v", core.ops())
	}
	for i, a := range core.audits {
		if a.Op != want[i] {
			t.Errorf("audit %d = %s, want %s", i, a.Op, want[i])
		}
		appMode(a.Op, a.Who)
		sub := map[string]string{"AWD_RECORDED": "recorded_by_sub", "RICE_LOT_RECORDED": "recorded_by_sub", "PLOT_HOUSEHOLD_CHANGED": "changed_by_sub"}[a.Op]
		if a.Details[sub] != "o1" {
			t.Errorf("%s: %s = %v in %v", a.Op, sub, a.Details[sub], a.Details)
		}
		if raw, _ := json.Marshal(a.Details); strings.Contains(string(raw), "Cán Bộ") {
			t.Errorf("%s names the person: %s", a.Op, raw)
		}
	}
	if len(core.events) != 1 {
		t.Fatalf("events = %v", core.events)
	}
	appMode("event", core.events[0].Who)
	// the photo upload goes with the user's token, as dragon-fruit does
	// the actions run in app mode already (the actor token has no user to forward)
}
