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
	seasons       map[string][]Season
	received      map[string]map[int64]bool
	unassigned    map[string][]*fakeUnassigned
	events        map[string][]*fakeEvent
}

type fakeUnassigned struct {
	Unassigned
	assigned, voided bool
}

type fakeEvent struct {
	OutEvent
	sent bool
}

func newFakeStore() *fakeStore {
	return &fakeStore{postings: map[string][]Posting{}, settlements: map[string][]Settlement{}, supervisors: map[string][]Supervisor{},
		distributions: map[string][]Distribution{}, lines: map[string][]Line{}, seasons: map[string][]Season{},
		received: map[string]map[int64]bool{}, unassigned: map[string][]*fakeUnassigned{}, events: map[string][]*fakeEvent{}}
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
	s.markChanged(htx, p)
	return nil
}

// markChanged: a posting after the settlement was issued marks it (the SQL of insertPosting and AddPosting).
func (s *fakeStore) markChanged(htx string, p Posting) {
	if p.HouseholdID == "" || p.SeasonCode == "" || p.SourceApp == "coop-ledger" {
		return
	}
	for i, st := range s.settlements[htx] {
		if st.HouseholdID == p.HouseholdID && st.SeasonCode == p.SeasonCode && (st.Status == "ISSUED" || st.Status == "PAID") {
			s.settlements[htx][i].ChangedAfter = true
		}
	}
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
		if p.PostedOn.Year() != year || debtKindLabels[p.Kind] != "" {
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
		if p.PostedOn.Year() != year || p.Scope != "INTERNAL" || p.HouseholdID == "" || debtKindLabels[p.Kind] != "" {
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

// inSeason follows the SQL: the posting names the season, or names none and its day falls in the season's days.
func (s *fakeStore) inSeason(htx string, p Posting, season string) bool {
	if p.SeasonCode == season {
		return true
	}
	for _, se := range s.seasons[htx] {
		if p.SeasonCode == "" && p.SourceApp != "manual" && se.Code == season && !p.PostedOn.Before(se.StartsOn) && !p.PostedOn.After(se.EndsOn) {
			return true
		}
	}
	return false
}

func (s *fakeStore) SeasonPostings(_ context.Context, htx, household, season string) ([]Posting, error) {
	var out []Posting
	for _, p := range s.postings[htx] {
		if p.Scope == "INTERNAL" && p.HouseholdID == household && s.inSeason(htx, p, season) {
			out = append(out, p)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out, nil
}

func (s *fakeStore) SeasonCandidates(ctx context.Context, htx string, before time.Time, limit int) ([]SeasonPair, error) {
	var out []SeasonPair
	for _, se := range s.seasons[htx] {
		if !se.EndsOn.Before(before) {
			continue
		}
		seen := map[string]bool{}
		for _, p := range s.postings[htx] {
			if p.Scope != "INTERNAL" || p.HouseholdID == "" || seen[p.HouseholdID] || !s.inSeason(htx, p, se.Code) {
				continue
			}
			seen[p.HouseholdID] = true
			if _, exists, _ := s.FindSettlement(ctx, htx, p.HouseholdID, se.Code); !exists {
				out = append(out, SeasonPair{HouseholdID: p.HouseholdID, HouseholdName: p.HouseholdName, SeasonCode: se.Code})
			}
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

func (s *fakeStore) FindSettlementByID(_ context.Context, htx, id string) (Settlement, bool, error) {
	for _, o := range s.settlements[htx] {
		if o.ID == id {
			return o, true, nil
		}
	}
	return Settlement{}, false, nil
}

// CreateIssuedSettlement follows the SQL: nothing is kept when the basis moved, record fails or the member has a row for the season.
func (s *fakeStore) CreateIssuedSettlement(ctx context.Context, htx string, st Settlement, on time.Time, basisIDs []string, build func(id string) IssueExtras, record func(id string) error) (Settlement, bool, error) {
	current, _ := s.SeasonPostings(ctx, htx, st.HouseholdID, st.SeasonCode)
	if !sameIDs(current, basisIDs) {
		return Settlement{}, false, errBasisChanged
	}
	for _, o := range s.settlements[htx] {
		if o.HouseholdID == st.HouseholdID && o.SeasonCode == st.SeasonCode {
			return Settlement{}, false, nil
		}
	}
	id := s.id()
	extras := build(id)
	if err := record(id); err != nil {
		return Settlement{}, false, err
	}
	due := on.AddDate(0, 0, 7)
	st.ID, st.Status, st.IssuedOn, st.DueOn = id, "ISSUED", &on, &due
	s.settlements[htx] = append(s.settlements[htx], st)
	for _, p := range extras.Offsets {
		s.insert(htx, p)
	}
	s.events[htx] = append(s.events[htx], &fakeEvent{OutEvent: extras.Event})
	return st, true, nil
}

// insert is insertPosting: a source already posted or a posting already reversed is left alone; a new posting marks an issued settlement.
func (s *fakeStore) insert(htx string, p Posting) bool {
	for _, o := range s.postings[htx] {
		if (p.SourceRef != "" && o.SourceApp == p.SourceApp && o.SourceRef == p.SourceRef) || (p.ReversesID != "" && o.ReversesID == p.ReversesID) {
			return false
		}
	}
	p.ID, p.Scope = s.id(), "INTERNAL"
	if p.HouseholdName == "" {
		for _, o := range s.postings[htx] {
			if o.HouseholdID == p.HouseholdID && o.HouseholdName != "" {
				p.HouseholdName = o.HouseholdName
			}
		}
	}
	s.postings[htx] = append(s.postings[htx], p)
	if p.SeasonCode != "" && p.SourceApp != "coop-ledger" {
		for i, st := range s.settlements[htx] {
			if st.HouseholdID == p.HouseholdID && st.SeasonCode == p.SeasonCode && (st.Status == "ISSUED" || st.Status == "PAID") {
				s.settlements[htx][i].ChangedAfter = true
			}
		}
	}
	return true
}

func (s *fakeStore) EventReceived(_ context.Context, htx string, id int64) (bool, error) {
	return s.received[htx][id], nil
}

func (s *fakeStore) ApplyEvent(_ context.Context, htx string, id int64, topic string, eff Effect) (bool, error) {
	if s.received[htx] == nil {
		s.received[htx] = map[int64]bool{}
	}
	if s.received[htx][id] {
		return false, nil
	}
	s.received[htx][id] = true
	switch {
	case eff.Posting != nil:
		s.insert(htx, *eff.Posting)
	case eff.Park != nil:
		for _, u := range s.unassigned[htx] {
			if u.SourceApp == eff.Park.SourceApp && u.SourceRef == eff.Park.SourceRef {
				return true, nil
			}
		}
		u := *eff.Park
		u.ID, u.Topic = s.id(), topic
		s.unassigned[htx] = append(s.unassigned[htx], &fakeUnassigned{Unassigned: u})
	case eff.Void != nil:
		for _, o := range s.postings[htx] {
			if o.SourceApp == eff.Void.SourceApp && o.SourceRef == eff.Void.OriginalRef && o.HouseholdID != "" {
				s.insert(htx, reversalOf(o, *eff.Void))
				return true, nil
			}
		}
		for _, u := range s.unassigned[htx] {
			if u.SourceApp == eff.Void.SourceApp && u.SourceRef == eff.Void.OriginalRef && !u.assigned {
				u.voided = true
			}
		}
	}
	return true, nil
}

func (s *fakeStore) SeasonOn(_ context.Context, htx string, day time.Time) (string, error) {
	for _, se := range s.seasons[htx] {
		if !day.Before(se.StartsOn) && !day.After(se.EndsOn) {
			return se.Code, nil
		}
	}
	return "", nil
}

func (s *fakeStore) ListSeasons(_ context.Context, htx string) ([]Season, error) {
	return append([]Season(nil), s.seasons[htx]...), nil
}

func (s *fakeStore) AddSeason(_ context.Context, htx string, se Season) error {
	for _, o := range s.seasons[htx] {
		if o.Code == se.Code {
			return errDuplicate
		}
		if !o.StartsOn.After(se.EndsOn) && !o.EndsOn.Before(se.StartsOn) {
			return errOverlap
		}
	}
	s.seasons[htx] = append(s.seasons[htx], se)
	return nil
}

func (s *fakeStore) DeleteSeason(_ context.Context, htx, code string) error {
	for _, p := range s.postings[htx] {
		if p.SeasonCode == code || (p.SeasonCode == "" && s.inSeason(htx, p, code)) {
			return errInUse
		}
	}
	for _, st := range s.settlements[htx] {
		if st.SeasonCode == code {
			return errInUse
		}
	}
	var keep []Season
	for _, o := range s.seasons[htx] {
		if o.Code != code {
			keep = append(keep, o)
		}
	}
	s.seasons[htx] = keep
	return nil
}

func (s *fakeStore) ListUnassigned(_ context.Context, htx string) ([]Unassigned, error) {
	var out []Unassigned
	for _, u := range s.unassigned[htx] {
		if !u.assigned && !u.voided {
			out = append(out, u.Unassigned)
		}
	}
	return out, nil
}

func (s *fakeStore) AssignDocument(ctx context.Context, htx, id, household, name, by string) (bool, error) {
	for _, u := range s.unassigned[htx] {
		if u.ID == id && !u.assigned && !u.voided {
			u.assigned = true
			if u.SeasonCode == "" {
				u.SeasonCode, _ = s.SeasonOn(ctx, htx, u.PostedOn)
			}
			s.insert(htx, assignedPosting(u.Unassigned, household, name, by))
			return true, nil
		}
	}
	return false, nil
}

func (s *fakeStore) UnsentEvents(_ context.Context, htx string, limit int) ([]OutEvent, error) {
	var out []OutEvent
	for _, e := range s.events[htx] {
		if !e.sent && len(out) < limit {
			e.OutEvent.ID = e.Subject
			out = append(out, e.OutEvent)
		}
	}
	return out, nil
}

func (s *fakeStore) MarkEventSent(_ context.Context, htx, id string, _ int64) error {
	for _, e := range s.events[htx] {
		if e.Subject == id {
			e.sent = true
		}
	}
	return nil
}

func (s *fakeStore) MarkEventFailed(_ context.Context, htx, id, _ string) error {
	for _, e := range s.events[htx] {
		if e.Subject == id {
			e.Attempts++
		}
	}
	return nil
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
	reads          map[string]map[string]any // "provider/name?query" to the answer
	readErrs       map[string]error
	readCalls      []string
	emitted        []string // topic and subject of each event sent
	failEmit       error
}

func (c *fakeCore) Read(_ context.Context, htx, provider, name string, query url.Values) (map[string]any, error) {
	key := provider + "/" + name + "?" + query.Encode()
	c.readCalls = append(c.readCalls, htx+" "+key)
	if err := c.readErrs[key]; err != nil {
		return nil, err
	}
	if answer, ok := c.reads[key]; ok {
		return answer, nil
	}
	return nil, &CoreError{Status: 404, Code: "not_found"}
}

func (c *fakeCore) Emit(_ context.Context, _ Caller, topic, subject string, _ map[string]any) (int64, error) {
	if c.failEmit != nil {
		return 0, c.failEmit
	}
	c.emitted = append(c.emitted, topic+" "+subject)
	return int64(len(c.emitted)), nil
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

func (s *fakeStore) PurchaseTotal(_ context.Context, htx string, from, to time.Time) (*int64, error) {
	var vnd *int64
	for _, p := range s.postings[htx] {
		if d := p.PostedOn.Format(dateLayout); p.Scope == "INTERNAL" && p.Kind == "SALE" && d >= from.Format(dateLayout) && d < to.Format(dateLayout) {
			if vnd == nil {
				vnd = new(int64)
			}
			*vnd += p.AmountVND
		}
	}
	return vnd, nil
}
