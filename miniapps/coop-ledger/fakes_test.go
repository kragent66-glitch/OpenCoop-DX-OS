// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http/httptest"
	"net/url"
	"os"
	"sort"
	"strings"
	"testing"
	"time"
)

// fakeStore keeps one cooperative's ledger in memory and follows the PgStore's rules.
type fakeStore struct {
	postings      map[string][]Posting
	settlements   map[string][]Settlement
	supervisors   map[string][]Supervisor
	distributions map[string][]Distribution
	lines         map[string][]Line
	nextID        int
}

func newFakeStore() *fakeStore {
	return &fakeStore{postings: map[string][]Posting{}, settlements: map[string][]Settlement{}, supervisors: map[string][]Supervisor{},
		distributions: map[string][]Distribution{}, lines: map[string][]Line{}}
}

func (s *fakeStore) id() string {
	s.nextID++
	return fmt.Sprintf("00000000-0000-0000-0000-%012d", s.nextID)
}

func (s *fakeStore) AddPosting(_ context.Context, htx string, p Posting) error {
	for _, o := range s.postings[htx] {
		if p.SourceRef != "" && o.SourceApp == p.SourceApp && o.SourceRef == p.SourceRef {
			return errDuplicate
		}
	}
	p.ID = s.id()
	s.postings[htx] = append(s.postings[htx], p)
	return nil
}

func (s *fakeStore) ListPostings(_ context.Context, htx string, year, limit int) ([]Posting, error) {
	var out []Posting
	for _, p := range s.postings[htx] {
		if p.PostedOn.Year() == year {
			out = append(out, p)
		}
	}
	return out, nil
}

func (s *fakeStore) YearResults(_ context.Context, htx string, year int) (int64, int64, error) {
	var in, ex int64
	for _, p := range s.postings[htx] {
		if p.PostedOn.Year() != year {
			continue
		}
		if p.Scope == "INTERNAL" {
			in += p.AmountVND
		} else {
			ex += p.AmountVND
		}
	}
	return in, ex, nil
}

func (s *fakeStore) YearUsage(_ context.Context, htx string, year int) ([]Usage, error) {
	by := map[string]*Usage{}
	var ids []string
	for _, p := range s.postings[htx] {
		if p.PostedOn.Year() != year || p.Scope != "INTERNAL" || p.HouseholdID == "" {
			continue
		}
		if by[p.HouseholdID] == nil {
			by[p.HouseholdID] = &Usage{HouseholdID: p.HouseholdID, HouseholdName: p.HouseholdName}
			ids = append(ids, p.HouseholdID)
		}
		by[p.HouseholdID].UsageVND += p.ServiceUsageVND
	}
	sort.Strings(ids)
	var out []Usage
	for _, id := range ids {
		if by[id].UsageVND > 0 {
			out = append(out, *by[id])
		}
	}
	return out, nil
}

func (s *fakeStore) FindSettlement(_ context.Context, htx, household, season string) (Settlement, bool, error) {
	for _, o := range s.settlements[htx] {
		if o.HouseholdID == household && o.SeasonCode == season {
			return o, true, nil
		}
	}
	return Settlement{}, false, nil
}

// seasonTotals follows the SQL: internal postings of the pair, by kind, a negative total counts 0.
func (s *fakeStore) seasonTotals(htx, household, season string) (SeasonTotals, bool) {
	t, found := SeasonTotals{HouseholdID: household, SeasonCode: season}, false
	sums := map[string]int64{}
	for _, p := range s.postings[htx] {
		if p.Scope == "INTERNAL" && p.HouseholdID == household && p.SeasonCode == season && season != "" {
			found, t.HouseholdName = true, p.HouseholdName
			sums[p.Kind] += p.AmountVND
		}
	}
	t.SalesVND, t.InterestVND, t.ServiceFeeVND = max(sums["SALE"], 0), max(sums["INTEREST"], 0), max(sums["SERVICE_FEE"], 0)
	return t, found
}

func (s *fakeStore) SeasonTotals(_ context.Context, htx, household, season string) (SeasonTotals, bool, error) {
	t, found := s.seasonTotals(htx, household, season)
	return t, found, nil
}

func (s *fakeStore) SeasonCandidates(ctx context.Context, htx string, limit int) ([]SeasonTotals, error) {
	seen := map[[2]string]bool{}
	var out []SeasonTotals
	for _, p := range s.postings[htx] {
		pair := [2]string{p.SeasonCode, p.HouseholdID}
		if p.Scope != "INTERNAL" || p.SeasonCode == "" || seen[pair] {
			continue
		}
		seen[pair] = true
		if _, exists, _ := s.FindSettlement(ctx, htx, p.HouseholdID, p.SeasonCode); !exists {
			t, _ := s.seasonTotals(htx, p.HouseholdID, p.SeasonCode)
			out = append(out, t)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].SeasonCode < out[j].SeasonCode || (out[i].SeasonCode == out[j].SeasonCode && out[i].HouseholdID < out[j].HouseholdID)
	})
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

func (s *fakeStore) CreateSettlement(_ context.Context, htx string, st Settlement) (string, error) {
	for _, o := range s.settlements[htx] {
		if o.HouseholdID == st.HouseholdID && o.SeasonCode == st.SeasonCode {
			return "", errDuplicate
		}
	}
	st.ID, st.Status = s.id(), "DRAFT"
	s.settlements[htx] = append(s.settlements[htx], st)
	return st.ID, nil
}

func (s *fakeStore) ListSettlements(_ context.Context, htx string, limit int) ([]Settlement, error) {
	return append([]Settlement(nil), s.settlements[htx]...), nil
}

func (s *fakeStore) stepSettlement(htx, id, from string, change func(*Settlement)) bool {
	for i, st := range s.settlements[htx] {
		if st.ID == id && st.Status == from {
			change(&s.settlements[htx][i])
			return true
		}
	}
	return false
}

func (s *fakeStore) IssueSettlement(_ context.Context, htx, id string, on time.Time, record func() error) (bool, error) {
	if !s.stepSettlement(htx, id, "DRAFT", func(*Settlement) {}) {
		return false, nil
	}
	if err := record(); err != nil {
		return false, err // as the rollback: nothing changed
	}
	due := on.AddDate(0, 0, 7)
	return s.stepSettlement(htx, id, "DRAFT", func(st *Settlement) { st.Status, st.IssuedOn, st.DueOn = "ISSUED", &on, &due }), nil
}

func (s *fakeStore) PaySettlement(_ context.Context, htx, id string, on time.Time) (bool, error) {
	for _, st := range s.settlements[htx] {
		if st.ID == id && st.NetVND < 0 {
			return false, nil // as the SQL: AND net_vnd >= 0
		}
	}
	return s.stepSettlement(htx, id, "ISSUED", func(st *Settlement) { st.Status, st.PaidOn = "PAID", &on }), nil
}

func (s *fakeStore) VoidSettlement(_ context.Context, htx, id string) (bool, error) {
	return s.stepSettlement(htx, id, "DRAFT", func(st *Settlement) { st.Status = "VOID" }), nil
}

func (s *fakeStore) ListSupervisors(_ context.Context, htx string) ([]Supervisor, error) {
	return append([]Supervisor(nil), s.supervisors[htx]...), nil
}

func (s *fakeStore) AddSupervisor(_ context.Context, htx string, sv Supervisor) error {
	for _, o := range s.supervisors[htx] {
		if o.UserID == sv.UserID {
			return nil
		}
	}
	s.supervisors[htx] = append(s.supervisors[htx], sv)
	return nil
}

func (s *fakeStore) RemoveSupervisor(_ context.Context, htx, user string) error {
	var keep []Supervisor
	for _, o := range s.supervisors[htx] {
		if o.UserID != user {
			keep = append(keep, o)
		}
	}
	s.supervisors[htx] = keep
	return nil
}

func (s *fakeStore) CreateDistribution(_ context.Context, htx string, d Distribution, lines []Line) (string, error) {
	for _, o := range s.distributions[htx] {
		if o.FiscalYear == d.FiscalYear {
			return "", errDuplicate
		}
	}
	d.ID, d.Status = s.id(), "DRAFT"
	s.distributions[htx] = append(s.distributions[htx], d)
	for _, l := range lines {
		l.DistributionID = d.ID
		s.lines[htx] = append(s.lines[htx], l)
	}
	return d.ID, nil
}

func (s *fakeStore) ListDistributions(_ context.Context, htx string) ([]Distribution, error) {
	return append([]Distribution(nil), s.distributions[htx]...), nil
}

func (s *fakeStore) GetDistribution(_ context.Context, htx, id string) (Distribution, []Line, bool, error) {
	for _, d := range s.distributions[htx] {
		if d.ID == id {
			var out []Line
			for _, l := range s.lines[htx] {
				if l.DistributionID == id {
					out = append(out, l)
				}
			}
			return d, out, true, nil
		}
	}
	return Distribution{}, nil, false, nil
}

func (s *fakeStore) stepDist(htx, id, from string, ok func(Distribution) bool, change func(*Distribution)) bool {
	for i, d := range s.distributions[htx] {
		if d.ID == id && d.Status == from && ok(d) {
			change(&s.distributions[htx][i])
			return true
		}
	}
	return false
}

func (s *fakeStore) CheckDistribution(_ context.Context, htx, id, sub, name string, at time.Time) (bool, error) {
	return s.stepDist(htx, id, "DRAFT", func(d Distribution) bool { return d.PreparedBySub != sub },
		func(d *Distribution) {
			d.Status, d.CheckedBySub, d.CheckedByName, d.CheckedAt = "CHECKED", sub, name, &at
		}), nil
}

func (s *fakeStore) ApproveDistribution(_ context.Context, htx, id, ref string, on time.Time, record func() error) (bool, error) {
	if !s.stepDist(htx, id, "CHECKED", func(Distribution) bool { return true }, func(*Distribution) {}) {
		return false, nil
	}
	if err := record(); err != nil {
		return false, err // as the rollback: nothing changed
	}
	return s.stepDist(htx, id, "CHECKED", func(Distribution) bool { return true },
		func(d *Distribution) { d.Status, d.AssemblyRef, d.ApprovedOn = "APPROVED", ref, &on }), nil
}

func (s *fakeStore) DiscardDistribution(_ context.Context, htx, id string) (bool, error) {
	for i, d := range s.distributions[htx] {
		if d.ID == id && d.Status == "DRAFT" {
			s.distributions[htx] = append(s.distributions[htx][:i], s.distributions[htx][i+1:]...)
			var keep []Line
			for _, l := range s.lines[htx] {
				if l.DistributionID != id {
					keep = append(keep, l)
				}
			}
			s.lines[htx] = keep
			return true, nil
		}
	}
	return false, nil
}

func (s *fakeStore) ApprovedLines(_ context.Context, htx string, households []string) ([]Line, error) {
	var out []Line
	for _, d := range s.distributions[htx] {
		if d.Status != "APPROVED" {
			continue
		}
		for _, l := range s.lines[htx] {
			for _, h := range households {
				if l.DistributionID == d.ID && l.HouseholdID == h {
					l.FiscalYear = d.FiscalYear
					out = append(out, l)
				}
			}
		}
	}
	return out, nil
}

type fakeAudit struct {
	who         Caller
	op, subject string
	details     map[string]any
}

type fakeCore struct {
	households     []Household
	failHouseholds error
	audits         []fakeAudit
	failAudit      error
}

func (c *fakeCore) RecordAudit(_ context.Context, who Caller, op, subject string, details map[string]any) error {
	if c.failAudit != nil {
		return c.failAudit
	}
	c.audits = append(c.audits, fakeAudit{who, op, subject, details})
	return nil
}

func (c *fakeCore) Households(_ context.Context, authorization, role string) ([]Household, error) {
	return c.households, c.failHouseholds
}

const testSecret = "s3cret-gateway-key"

var testNow = time.Date(2026, 11, 30, 3, 0, 0, 0, time.UTC) // 10:00 in Vietnam, 30 November 2026

func day(y int, m time.Month, d int) time.Time { return time.Date(y, m, d, 0, 0, 0, 0, time.UTC) }

func newTestServer(t *testing.T) (*Server, *fakeStore, *fakeCore) {
	t.Helper()
	store, core := newFakeStore(), &fakeCore{}
	return NewServer(store, core, Config{Secret: testSecret, Now: func() time.Time { return testNow }}), store, core
}

func userToken(sub, name, htx string, roles ...string) string {
	payload, _ := json.Marshal(map[string]any{"sub": sub, "name": name, "htx_code": htx, "realm_access": map[string]any{"roles": roles}})
	return "Bearer x." + base64.RawURLEncoding.EncodeToString(payload) + ".y"
}

var (
	managerST    = userToken("u1", "Quan Ly", "ST", "manager")
	accountantST = userToken("u4", "Ke Toan", "ST", "accountant")
	officerST    = userToken("u2", "Can Bo", "ST", "officer")
	farmerST     = userToken("u3", "Nong Ho Ba", "ST", "farmer")
	boardST      = userToken("u5", "Kiem Soat Vien", "ST", "farmer") // a farmer the manager names to the board
)

func do(server *Server, method, path, authorization string, form url.Values) *httptest.ResponseRecorder {
	body := ""
	if form != nil {
		body = form.Encode()
	}
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("X-Dxos-App-Gateway", testSecret)
	if form != nil {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	if authorization != "" {
		req.Header.Set("Authorization", authorization)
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

func lacks(t *testing.T, rec *httptest.ResponseRecorder, nots ...string) {
	t.Helper()
	for _, not := range nots {
		if strings.Contains(rec.Body.String(), not) {
			t.Errorf("the page must not contain %q", not)
		}
	}
}

var errNoCore = errors.New("the core did not answer")

func TestMain(m *testing.M) {
	log.SetOutput(io.Discard)
	os.Exit(m.Run())
}
