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
	"strings"
	"testing"
	"time"
)

// fakeStore keeps one cooperative's data in memory and runs the same checks, in the same order, as the PgStore.
type fakeStore struct {
	pools      map[string]Pool
	contracts  map[string][]Contract // without balances: they are computed like the SQL does
	purchases  map[string][]Purchase
	quotes     map[string][]Quote
	deliveries map[string][]Delivery
	repayments map[string][]Repayment
	nextID     int
}

func newFakeStore() *fakeStore {
	return &fakeStore{pools: map[string]Pool{}, contracts: map[string][]Contract{}, purchases: map[string][]Purchase{},
		quotes: map[string][]Quote{}, deliveries: map[string][]Delivery{}, repayments: map[string][]Repayment{}}
}

func (s *fakeStore) id() string {
	s.nextID++
	return fmt.Sprintf("00000000-0000-0000-0000-%012d", s.nextID)
}

func (s *fakeStore) GetPool(_ context.Context, htx string) (Pool, bool, error) {
	p, ok := s.pools[htx]
	return p, ok, nil
}

func (s *fakeStore) SavePool(_ context.Context, htx string, p Pool) error {
	s.pools[htx] = p
	return nil
}

func (s *fakeStore) ListContracts(_ context.Context, htx string) ([]Contract, error) {
	var out []Contract
	for _, c := range s.contracts[htx] {
		c.ConfirmedVND, c.PendingVND, c.RepaidVND = 0, 0, 0
		for _, d := range s.deliveries[htx] {
			if d.ContractID == c.ID && d.Status == "CONFIRMED" {
				c.ConfirmedVND += d.AmountVND
			}
			if d.ContractID == c.ID && d.Status == "PENDING" {
				c.PendingVND += d.AmountVND
			}
		}
		for _, r := range s.repayments[htx] {
			if r.ContractID == c.ID {
				c.RepaidVND += r.AmountVND
			}
		}
		out = append(out, c)
	}
	return out, nil
}

func (s *fakeStore) CreateContract(_ context.Context, htx string, c Contract) (string, error) {
	for _, other := range s.contracts[htx] {
		if other.HouseholdID == c.HouseholdID && other.SeasonCode == c.SeasonCode {
			return "", errDuplicateContract
		}
	}
	c.ID = s.id()
	s.contracts[htx] = append(s.contracts[htx], c)
	return c.ID, nil
}

func (s *fakeStore) HoldContract(ctx context.Context, htx, id, by string, at time.Time, check func(Contract) error, record func(Contract) error) error {
	if _, ok := s.pools[htx]; !ok {
		return errNoPool
	}
	contracts, _ := s.ListContracts(ctx, htx)
	for i, c := range s.contracts[htx] {
		if c.ID != id {
			continue
		}
		if c.HeldAt != nil {
			return nil // already held: nothing changes
		}
		listed, _ := findContract(contracts, id)
		if err := check(listed); err != nil {
			return err
		}
		c.HeldAt, c.HeldBy = &at, by
		if err := record(c); err != nil {
			return err
		}
		s.contracts[htx][i] = c
		return nil
	}
	return errNoContract
}

func (s *fakeStore) ReleaseContract(_ context.Context, htx, id string, record func(Contract) error) error {
	if _, ok := s.pools[htx]; !ok {
		return errNoPool
	}
	for i, c := range s.contracts[htx] {
		if c.ID != id {
			continue
		}
		if c.HeldAt == nil {
			return errNotHeld
		}
		if err := record(c); err != nil {
			return err
		}
		s.contracts[htx][i].HeldAt, s.contracts[htx][i].HeldBy = nil, ""
		return nil
	}
	return errNoContract
}

func (s *fakeStore) ListPurchases(_ context.Context, htx string, limit int) ([]Purchase, error) {
	return append([]Purchase(nil), s.purchases[htx]...), nil
}

func (s *fakeStore) GetPurchase(_ context.Context, htx, id string) (Purchase, []Quote, bool, error) {
	for _, p := range s.purchases[htx] {
		if p.ID == id {
			var qs []Quote
			for _, q := range s.quotes[htx] {
				if q.PurchaseID == id {
					qs = append(qs, q)
				}
			}
			return p, qs, true, nil
		}
	}
	return Purchase{}, nil, false, nil
}

func (s *fakeStore) CreatePurchase(_ context.Context, htx string, p Purchase) (string, error) {
	p.ID, p.Status = s.id(), "OPEN"
	s.purchases[htx] = append(s.purchases[htx], p)
	return p.ID, nil
}

func (s *fakeStore) AddQuote(_ context.Context, htx string, q Quote) error {
	q.ID = s.id()
	s.quotes[htx] = append(s.quotes[htx], q)
	return nil
}

func (s *fakeStore) AwardPurchase(_ context.Context, htx, id, quoteID string) (bool, error) {
	for i, p := range s.purchases[htx] {
		if p.ID == id && p.Status == "OPEN" {
			s.purchases[htx][i].Status, s.purchases[htx][i].AwardedQuoteID = "AWARDED", quoteID
			return true, nil
		}
	}
	return false, nil
}

func (s *fakeStore) fill(htx string, d Delivery) Delivery {
	for _, p := range s.purchases[htx] {
		if p.ID == d.PurchaseID {
			d.ItemName, d.Unit = p.ItemName, p.Unit
		}
	}
	for _, c := range s.contracts[htx] {
		if c.ID == d.ContractID {
			d.HouseholdID, d.HouseholdName = c.HouseholdID, c.HouseholdName
		}
	}
	return d
}

func (s *fakeStore) ListDeliveries(_ context.Context, htx string, limit int) ([]Delivery, error) {
	var out []Delivery
	for _, d := range s.deliveries[htx] {
		out = append(out, s.fill(htx, d))
	}
	return out, nil
}

func (s *fakeStore) CreateDelivery(ctx context.Context, htx string, d Delivery, check func(Pool, []Contract) error) (string, error) {
	pool, ok := s.pools[htx]
	if !ok {
		return "", errNoPool
	}
	contracts, _ := s.ListContracts(ctx, htx)
	if err := check(pool, contracts); err != nil {
		return "", err
	}
	d.ID, d.Status = s.id(), "PENDING"
	s.deliveries[htx] = append(s.deliveries[htx], d)
	return d.ID, nil
}

func (s *fakeStore) ConfirmDelivery(ctx context.Context, htx, id, by string, at time.Time, check func(Pool, []Contract, Delivery) error, record func(Delivery) error) error {
	pool, ok := s.pools[htx]
	if !ok {
		return errNoPool
	}
	contracts, _ := s.ListContracts(ctx, htx)
	for i, d := range s.deliveries[htx] {
		if d.ID != id {
			continue
		}
		if d.Status != "PENDING" {
			return errNotPending
		}
		d = s.fill(htx, d)
		if err := check(pool, contracts, d); err != nil {
			return err
		}
		d.Status, d.ConfirmedAt, d.ConfirmedByName = "CONFIRMED", &at, by
		if err := record(d); err != nil {
			return err // like the rollback: nothing changed
		}
		s.deliveries[htx][i] = d
		return nil
	}
	return errNotPending
}

func (s *fakeStore) VoidDelivery(_ context.Context, htx, id string) (bool, error) {
	for i, d := range s.deliveries[htx] {
		if d.ID == id && d.Status == "PENDING" {
			s.deliveries[htx][i].Status = "VOID"
			return true, nil
		}
	}
	return false, nil
}

func (s *fakeStore) AddRepayment(ctx context.Context, htx string, r Repayment, check func([]Contract) error, record func(Repayment) error) error {
	if _, ok := s.pools[htx]; !ok {
		return errNoPool
	}
	contracts, _ := s.ListContracts(ctx, htx)
	if err := check(contracts); err != nil {
		return err
	}
	r.ID = s.id()
	if err := record(r); err != nil {
		return err
	}
	s.repayments[htx] = append(s.repayments[htx], r)
	return nil
}

func (s *fakeStore) ListRepayments(_ context.Context, htx string, limit int) ([]Repayment, error) {
	return append([]Repayment(nil), s.repayments[htx]...), nil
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
