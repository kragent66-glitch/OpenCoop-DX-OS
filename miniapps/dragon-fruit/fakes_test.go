// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime/multipart"
	"net/http/httptest"
	"net/url"
	"os"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeStore keeps everything in memory, keyed by cooperative like the real tables.
type fakeStore struct {
	mu         sync.Mutex
	markets    map[string]map[string]Market
	areas      map[string]map[string]GrowingArea // htx -> code
	facilities map[string]map[string]Facility
	orchards   map[string]map[string]Orchard
	cycles     map[string][]Cycle
	lighting   map[string][]LightingLog
	nextID     int
	failOn     string       // a method name that fails
	in         *fakeIntake  // the part of PR 2, made on first use
	pk         *fakePacking // the part of PR 3, made on first use
	cd         *fakeCold    // the part of PR 4, made on first use
	events     []*fakeEvent // the part of PR 5
}

func newFakeStore() *fakeStore {
	return &fakeStore{
		markets: map[string]map[string]Market{}, areas: map[string]map[string]GrowingArea{},
		facilities: map[string]map[string]Facility{}, orchards: map[string]map[string]Orchard{},
		cycles: map[string][]Cycle{}, lighting: map[string][]LightingLog{},
	}
}

func (s *fakeStore) fail(method string) error {
	if s.failOn == method {
		return errors.New("store failure")
	}
	return nil
}

func (s *fakeStore) id() string {
	s.nextID++
	return fmt.Sprintf("00000000-0000-0000-0000-%012d", s.nextID)
}

func sortedValues[T any](m map[string]T) []T {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]T, 0, len(keys))
	for _, k := range keys {
		out = append(out, m[k])
	}
	return out
}

func (s *fakeStore) ListMarkets(_ context.Context, htx string) ([]Market, error) {
	return sortedValues(s.markets[htx]), s.fail("ListMarkets")
}

func (s *fakeStore) SaveMarket(_ context.Context, htx string, m Market) error {
	if s.markets[htx] == nil {
		s.markets[htx] = map[string]Market{}
	}
	s.markets[htx][m.Code] = m
	return s.fail("SaveMarket")
}

func (s *fakeStore) ListGrowingAreas(_ context.Context, htx string) ([]GrowingArea, error) {
	return sortedValues(s.areas[htx]), nil
}

func (s *fakeStore) GetGrowingArea(_ context.Context, htx, code string) (GrowingArea, bool, error) {
	a, ok := s.areas[htx][code]
	return a, ok, nil
}

func (s *fakeStore) SaveGrowingArea(_ context.Context, htx string, a GrowingArea) error {
	if s.areas[htx] == nil {
		s.areas[htx] = map[string]GrowingArea{}
	}
	if old, ok := s.areas[htx][a.Code]; ok {
		a.ID, a.CertFileKey = old.ID, old.CertFileKey
	} else {
		a.ID = s.id()
	}
	s.areas[htx][a.Code] = a
	return nil
}

func (s *fakeStore) SetGrowingAreaCert(_ context.Context, htx, code, key string) (bool, error) {
	a, ok := s.areas[htx][code]
	if ok {
		a.CertFileKey = key
		s.areas[htx][code] = a
	}
	return ok, nil
}

func (s *fakeStore) ListFacilities(_ context.Context, htx string) ([]Facility, error) {
	return sortedValues(s.facilities[htx]), nil
}

func (s *fakeStore) GetFacility(_ context.Context, htx, code string) (Facility, bool, error) {
	f, ok := s.facilities[htx][code]
	return f, ok, nil
}

func (s *fakeStore) SaveFacility(_ context.Context, htx string, f Facility) error {
	if s.facilities[htx] == nil {
		s.facilities[htx] = map[string]Facility{}
	}
	if old, ok := s.facilities[htx][f.Code]; ok {
		f.ID, f.CertFileKey = old.ID, old.CertFileKey
	} else {
		f.ID = s.id()
	}
	s.facilities[htx][f.Code] = f
	return nil
}

func (s *fakeStore) SetFacilityCert(_ context.Context, htx, code, key string) (bool, error) {
	f, ok := s.facilities[htx][code]
	if ok {
		f.CertFileKey = key
		s.facilities[htx][code] = f
	}
	return ok, nil
}

func (s *fakeStore) withPUCCode(htx string, o Orchard) Orchard {
	o.PUCCode = ""
	for _, a := range s.areas[htx] {
		if a.ID == o.PUCID {
			o.PUCCode = a.Code
		}
	}
	return o
}

func (s *fakeStore) ListOrchards(_ context.Context, htx string) ([]Orchard, error) {
	var out []Orchard
	for _, o := range sortedValues(s.orchards[htx]) {
		out = append(out, s.withPUCCode(htx, o))
	}
	return out, s.fail("ListOrchards")
}

func (s *fakeStore) GetOrchard(_ context.Context, htx, code string) (Orchard, bool, error) {
	o, ok := s.orchards[htx][code]
	return s.withPUCCode(htx, o), ok, s.fail("GetOrchard")
}

func (s *fakeStore) SaveOrchard(_ context.Context, htx string, o Orchard) error {
	if s.orchards[htx] == nil {
		s.orchards[htx] = map[string]Orchard{}
	}
	if old, ok := s.orchards[htx][o.Code]; ok {
		o.ID, o.VietGAPFileKey = old.ID, old.VietGAPFileKey
	} else {
		o.ID = s.id()
	}
	o.Active = true
	s.orchards[htx][o.Code] = o
	return s.fail("SaveOrchard")
}

func (s *fakeStore) DeactivateOrchard(_ context.Context, htx, code string) error {
	if o, ok := s.orchards[htx][code]; ok {
		o.Active = false
		s.orchards[htx][code] = o
	}
	return nil
}

func (s *fakeStore) SetOrchardVietGAP(_ context.Context, htx, code, key string) (bool, error) {
	o, ok := s.orchards[htx][code]
	if ok {
		o.VietGAPFileKey = key
		s.orchards[htx][code] = o
	}
	return ok, nil
}

func (s *fakeStore) ListCycles(_ context.Context, htx, orchardID string) ([]Cycle, error) {
	var out []Cycle
	for _, c := range s.cycles[htx] {
		if c.OrchardID == orchardID {
			out = append(out, c)
		}
	}
	return out, nil
}

func (s *fakeStore) AddCycle(_ context.Context, htx string, c Cycle) error {
	for _, other := range s.cycles[htx] {
		if other.OrchardID == c.OrchardID && other.CycleCode == c.CycleCode {
			return errDuplicate
		}
	}
	c.ID = s.id()
	s.cycles[htx] = append(s.cycles[htx], c)
	return nil
}

func (s *fakeStore) SetCycleStatus(_ context.Context, htx, orchardID, code, status string) (bool, error) {
	for i, c := range s.cycles[htx] {
		if c.OrchardID == orchardID && c.CycleCode == code {
			s.cycles[htx][i].Status = status
			return true, nil
		}
	}
	return false, nil
}

func (s *fakeStore) ListLighting(_ context.Context, htx, orchardID string, limit int) ([]LightingLog, error) {
	var out []LightingLog
	for _, l := range s.lighting[htx] {
		if l.OrchardID == orchardID {
			for _, c := range s.cycles[htx] {
				if c.ID == l.CycleID {
					l.CycleCode = c.CycleCode
				}
			}
			out = append(out, l)
		}
	}
	return out, nil
}

func (s *fakeStore) AddLighting(_ context.Context, htx string, l LightingLog) error {
	l.ID = s.id()
	s.lighting[htx] = append(s.lighting[htx], l)
	if l.AdvancedByHTX {
		s.enqueue(htx, topicLightingAdvanced, "lighting:"+l.ID+":advanced", lightingAdvancedPayload(l))
	}
	return nil
}

func (s *fakeStore) Totals(_ context.Context, htx string) (OrchardTotals, error) {
	var t OrchardTotals
	for _, o := range s.orchards[htx] {
		if o.Active {
			t.Orchards++
			t.Pillars += o.PillarCount
		}
	}
	for _, c := range s.cycles[htx] {
		if c.Status != "CLOSED" {
			t.OpenCycles++
		}
	}
	return t, s.fail("Totals")
}

// fakeCore records what the plugin asks of the core and answers from fields the test sets.
type fakeCore struct {
	mu            sync.Mutex
	households    []Household
	householdErr  error
	householdRole []string
	uploads       []fakeUpload
	uploadErr     error
	fileStatus    map[string]string
	fileData      map[string][]byte
	fileType      map[string]string
	downloadErr   error
	audits        []fakeAudit
	auditResult   AuditResult
	eventsCalls   []fakeAudit
	notified      []fakeNotice
	failAudit     error
	failEvents    error
	failNotify    error
	registered    []string // "<mode>:<code>" of each cold room registered
	retired       []string
	failRegister  error
	coldLatest    map[string]ColdLatest
	failLatest    error
	latestCalls   []Caller
	coldReadings  map[string][]Reading // "<code>/<sensor>"
	failReadings  error
	readingCalls  []Caller
	emitted       []emitted
	failEmit      func(subject string) error // nil: the core takes every event
}

type fakeUpload struct {
	who         Caller
	name, ctype string
	size        int
}

var errNoCore = errors.New("the core did not answer")

func (c *fakeCore) Households(_ context.Context, who Caller, role string) ([]Household, error) {
	c.householdRole = append(c.householdRole, role)
	return c.households, c.householdErr
}

func (c *fakeCore) UploadFile(_ context.Context, who Caller, name, ctype string, data []byte) (string, error) {
	c.uploads = append(c.uploads, fakeUpload{who, name, ctype, len(data)})
	if c.uploadErr != nil {
		return "", c.uploadErr
	}
	key := "apps/dragon-fruit/BT/0000/" + name
	if c.fileData == nil {
		c.fileData = map[string][]byte{}
	}
	if c.fileType == nil {
		c.fileType = map[string]string{}
	}
	c.fileData[key] = append([]byte(nil), data...)
	c.fileType[key] = ctype
	return key, nil
}

func (c *fakeCore) FileStatus(_ context.Context, _ Caller, key string) (string, error) {
	if status, ok := c.fileStatus[key]; ok {
		return status, nil
	}
	return FilePending, nil
}

func (c *fakeCore) FileContent(_ context.Context, _ Caller, key string) ([]byte, string, error) {
	if c.downloadErr != nil {
		return nil, "", c.downloadErr
	}
	if data, ok := c.fileData[key]; ok {
		return data, c.fileType[key], nil
	}
	return pdfBytes, "application/pdf", nil
}

// ---- helpers for the handler tests ----

const testSecret = "a-long-test-gateway-secret"

var testNow = time.Date(2026, 11, 30, 3, 0, 0, 0, time.UTC) // 10:00 in Vietnam, 30 November 2026

func day(raw string) time.Time {
	t, err := time.Parse(dateLayout, raw)
	if err != nil {
		panic(err)
	}
	return t
}

func newTestServer(t *testing.T) (*Server, *fakeStore, *fakeCore) {
	t.Helper()
	store, core := newFakeStore(), &fakeCore{households: []Household{{ID: "hh-f1", Name: "Hộ của farmer f1"}}} // what Hasura answers the farmer f1
	server := NewServer(store, core, Config{Secret: testSecret, PublicBaseURL: "https://demo.example.org", Now: func() time.Time { return testNow }})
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
	manager = userToken("m1", "Quản lý", "BT", "manager")
	officer = userToken("o1", "Cán bộ", "BT", "officer")
	farmer  = userToken("f1", "Nông dân", "BT", "farmer")
)

// do sends a request through the gateway guard; form (nil for none) is sent as a form post.
func do(server *Server, method, path, authorization string, form url.Values, extra ...string) *httptest.ResponseRecorder {
	if form == nil {
		return doBody(server, method, path, authorization, "", "", extra...)
	}
	return doBody(server, method, path, authorization, "application/x-www-form-urlencoded", form.Encode(), extra...)
}

// doBody sends a request with a raw body. Extra headers come in name, value pairs; an empty value removes the header.
func doBody(server *Server, method, path, authorization, contentType, body string, extra ...string) *httptest.ResponseRecorder {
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

// upload posts one file field as multipart/form-data.
func upload(server *Server, path, authorization, filename string, data []byte) *httptest.ResponseRecorder {
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, _ := writer.CreateFormFile("file", filename)
	_, _ = part.Write(data)
	_ = writer.Close()
	return doBody(server, "POST", path, authorization, writer.FormDataContentType(), body.String())
}

func mustStatus(t *testing.T, rec *httptest.ResponseRecorder, want int) {
	t.Helper()
	if rec.Code != want {
		t.Fatalf("status %d, want %d; body:\n%s", rec.Code, want, rec.Body.String())
	}
}

func mustContain(t *testing.T, rec *httptest.ResponseRecorder, texts ...string) {
	t.Helper()
	for _, text := range texts {
		if !strings.Contains(rec.Body.String(), text) {
			t.Errorf("the page does not contain %q:\n%s", text, rec.Body.String())
		}
	}
}

func mustNotContain(t *testing.T, rec *httptest.ResponseRecorder, texts ...string) {
	t.Helper()
	for _, text := range texts {
		if strings.Contains(rec.Body.String(), text) {
			t.Errorf("the page contains %q", text)
		}
	}
}

// TestMain keeps the server's logs out of the test output.
func TestMain(m *testing.M) {
	log.SetOutput(io.Discard)
	os.Exit(m.Run())
}

// bg is the context of the calls the tests make on the fake store directly.
var bg = context.Background()

// The audit and notification part of the fake core (PR 3).
type fakeAudit struct {
	who         Caller
	op, subject string
	details     map[string]any
}

type fakeNotice struct {
	who Caller
	n   Notification
}

func (c *fakeCore) RecordAudit(_ context.Context, who Caller, op, subject string, details map[string]any) error {
	c.audits = append(c.audits, fakeAudit{who, op, subject, details})
	return c.failAudit
}

func (c *fakeCore) AuditEvents(_ context.Context, who Caller, subject string) (AuditResult, error) {
	c.eventsCalls = append(c.eventsCalls, fakeAudit{who: who, subject: subject})
	return c.auditResult, c.failEvents
}

func (c *fakeCore) Notify(_ context.Context, who Caller, n Notification) error {
	c.notified = append(c.notified, fakeNotice{who, n})
	return c.failNotify
}

func (s *fakeStore) GetLighting(_ context.Context, htx, id string) (LightingLog, bool, error) {
	for _, l := range s.lighting[htx] {
		if l.ID == id {
			for _, o := range s.orchards[htx] {
				if o.ID == l.OrchardID {
					l.HouseholdID = o.HouseholdID
				}
			}
			return l, true, nil
		}
	}
	return LightingLog{}, false, nil
}
