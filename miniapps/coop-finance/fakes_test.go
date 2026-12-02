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
	advances   map[string][]Advance
	received   map[string]map[int64]bool
	reminders  map[string]map[string]bool
	events     map[string][]OutEvent
	sentEvents map[string]bool
	shortfalls map[string][]Shortfall
	nextID     int
}

func newFakeStore() *fakeStore {
	return &fakeStore{pools: map[string]Pool{}, contracts: map[string][]Contract{}, purchases: map[string][]Purchase{},
		quotes: map[string][]Quote{}, deliveries: map[string][]Delivery{}, repayments: map[string][]Repayment{},
		advances: map[string][]Advance{}, received: map[string]map[int64]bool{}, reminders: map[string]map[string]bool{}, events: map[string][]OutEvent{},
		sentEvents: map[string]bool{}, shortfalls: map[string][]Shortfall{}}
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
				c.RepaidVND += r.normalized().PrincipalVND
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
			d.HouseholdID, d.HouseholdName, d.SeasonCode = c.HouseholdID, c.HouseholdName, c.SeasonCode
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
		contract, _ := findContract(contracts, d.ContractID)
		s.enqueue(htx, topicLoanDisbursed, "delivery:"+d.ID+":confirmed", disbursedPayload(d, contract))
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

func (s *fakeStore) enqueue(htx, topic, subject string, payload map[string]any) {
	for _, e := range s.events[htx] {
		if e.Topic == topic && e.Subject == subject {
			return
		}
	}
	s.events[htx] = append(s.events[htx], OutEvent{ID: s.id(), Topic: topic, Subject: subject, Payload: payload})
}

func (s *fakeStore) AddRepayment(ctx context.Context, htx string, r Repayment, check func([]Contract) error, record func(Repayment) error) error {
	if _, ok := s.pools[htx]; !ok {
		return errNoPool
	}
	contracts, _ := s.ListContracts(ctx, htx)
	if err := check(contracts); err != nil {
		return err
	}
	r = r.normalized()
	contract, _ := findContract(contracts, r.ContractID)
	if r.Kind == kindAdvance {
		_, book, _ := s.LoanBook(ctx, htx, contract.HouseholdID, contract.SeasonCode)
		if owed := computeBalance(book, farFuture).AdvancesVND; r.AmountVND > owed {
			return advanceExceeded(owed)
		}
	}
	r.ID = s.id()
	if err := record(r); err != nil {
		return err
	}
	s.repayments[htx] = append(s.repayments[htx], r)
	s.enqueue(htx, topicLoanRepaid, "repayment:"+r.ID, repaidPayload(r, contract))
	return nil
}

func (s *fakeStore) fillRepayment(htx string, r Repayment) Repayment {
	r = r.normalized()
	if r.ContractID == "" {
		return r // an offset of a household without a contract keeps its own household
	}
	for _, c := range s.contracts[htx] {
		if c.ID == r.ContractID {
			r.HouseholdName, r.HouseholdID, r.SeasonCode = c.HouseholdName, c.HouseholdID, c.SeasonCode
		}
	}
	return r
}

func (s *fakeStore) ListRepayments(_ context.Context, htx string, limit int) ([]Repayment, error) {
	var out []Repayment
	for _, r := range s.repayments[htx] {
		out = append(out, s.fillRepayment(htx, r))
	}
	return out, nil
}

func (s *fakeStore) GetRepayment(_ context.Context, htx, id string) (Repayment, bool, error) {
	for _, r := range s.repayments[htx] {
		if r.ID == id {
			return s.fillRepayment(htx, r), true, nil
		}
	}
	return Repayment{}, false, nil
}

func (s *fakeStore) GetDelivery(_ context.Context, htx, id string) (Delivery, bool, error) {
	for _, d := range s.deliveries[htx] {
		if d.ID == id {
			return s.fill(htx, d), true, nil
		}
	}
	return Delivery{}, false, nil
}

func (s *fakeStore) LoanBook(_ context.Context, htx, household, season string) (string, loanBook, error) {
	var book loanBook
	contractID := ""
	for _, c := range s.contracts[htx] {
		if c.HouseholdID == household && c.SeasonCode == season {
			contractID, book.InterestBP = c.ID, c.InterestBP
		}
	}
	if contractID != "" {
		for _, d := range s.deliveries[htx] {
			if d.ContractID == contractID && d.Status == "CONFIRMED" {
				book.Deliveries = append(book.Deliveries, bookDelivery{ConfirmedAt: *d.ConfirmedAt, AmountVND: d.AmountVND})
			}
		}
		for _, r := range s.repayments[htx] {
			if n := r.normalized(); r.ContractID == contractID {
				book.Repayments = append(book.Repayments, bookRepayment{PaidOn: r.PaidOn, PrincipalVND: n.PrincipalVND, InterestVND: n.InterestVND})
			}
		}
	}
	for _, a := range s.advances[htx] {
		if a.HouseholdID == household {
			book.Advances = append(book.Advances, datedAmount{On: a.AdvancedOn, AmountVND: a.AmountVND})
		}
	}
	for _, r := range s.repayments[htx] {
		n := s.fillRepayment(htx, r)
		if n.HouseholdID == household && n.AdvancesVND > 0 {
			book.AdvanceRepayments = append(book.AdvanceRepayments, datedAmount{On: r.PaidOn, AmountVND: n.AdvancesVND})
		}
	}
	return contractID, book, nil
}

func (s *fakeStore) AdvanceBalances(ctx context.Context, htx string) (map[string]int64, error) {
	out := map[string]int64{}
	for _, a := range s.advances[htx] {
		_, book, _ := s.LoanBook(ctx, htx, a.HouseholdID, "")
		out[a.HouseholdID] = computeBalance(book, farFuture).AdvancesVND
	}
	return out, nil
}

func (s *fakeStore) ListAdvances(_ context.Context, htx string, limit int) ([]Advance, error) {
	return append([]Advance(nil), s.advances[htx]...), nil
}

func (s *fakeStore) Received(_ context.Context, htx string, eventID int64) (bool, error) {
	return s.received[htx][eventID], nil
}

func (s *fakeStore) ReceiveEvent(ctx context.Context, htx string, eventID int64, topic string, effect EventEffect, record func(Repayment, Offset) error) (bool, error) {
	if s.received[htx][eventID] {
		return false, nil
	}
	if a := effect.Advance; a != nil {
		dup := false
		for _, other := range s.advances[htx] {
			dup = dup || other.LightingID == a.LightingID
		}
		if !dup {
			s.advances[htx] = append(s.advances[htx], *a)
		}
	}
	if o := effect.Offset; o != nil {
		seen := false
		for _, other := range s.repayments[htx] {
			seen = seen || other.SourceRef == offsetRef(o.SettlementID) // the guard of the store: a repayment or a shortfall of this settlement
		}
		for _, other := range s.shortfalls[htx] {
			seen = seen || other.SourceRef == offsetRef(o.SettlementID)
		}
		if !seen {
			contractID, book, _ := s.LoanBook(ctx, htx, o.HouseholdID, o.SeasonCode)
			r, applied, write := planOffset(contractID, book, *o)
			if write {
				r.ID = s.id()
			}
			newShortfall := false
			if short := o.Offset.Total() - applied.Total(); short > 0 {
				dup := false
				for _, f := range s.shortfalls[htx] {
					dup = dup || f.SourceRef == r.SourceRef
				}
				if !dup {
					s.shortfalls[htx] = append(s.shortfalls[htx], Shortfall{ID: s.id(), SourceRef: r.SourceRef, HouseholdID: o.HouseholdID, SeasonCode: o.SeasonCode,
						AskedVND: o.Offset.Total(), AppliedVND: applied.Total()})
					newShortfall = true
				}
			}
			if r.ID != "" || newShortfall {
				if err := record(r, o.Offset); err != nil {
					return false, err
				}
			}
			if write {
				s.repayments[htx] = append(s.repayments[htx], r)
			}
		}
	}
	if s.received[htx] == nil {
		s.received[htx] = map[int64]bool{}
	}
	s.received[htx][eventID] = true
	return true, nil
}

func (s *fakeStore) ListShortfalls(_ context.Context, htx string) ([]Shortfall, error) {
	return append([]Shortfall(nil), s.shortfalls[htx]...), nil
}

func (s *fakeStore) ResolveShortfall(_ context.Context, htx, id, by string) (bool, error) {
	for i, f := range s.shortfalls[htx] {
		if f.ID == id {
			s.shortfalls[htx] = append(s.shortfalls[htx][:i], s.shortfalls[htx][i+1:]...)
			return true, nil
		}
	}
	return false, nil
}

func (s *fakeStore) ClaimReminder(_ context.Context, htx, key string) (bool, error) {
	if s.reminders[htx][key] {
		return false, nil
	}
	if s.reminders[htx] == nil {
		s.reminders[htx] = map[string]bool{}
	}
	s.reminders[htx][key] = true
	return true, nil
}

func (s *fakeStore) ReleaseReminder(_ context.Context, htx, key string) error {
	delete(s.reminders[htx], key)
	return nil
}

func (s *fakeStore) UnsentEvents(_ context.Context, htx string, limit int) ([]OutEvent, error) {
	var out []OutEvent
	for _, e := range s.events[htx] {
		if !s.sentEvents[e.ID] && len(out) < limit {
			out = append(out, e)
		}
	}
	return out, nil
}

func (s *fakeStore) MarkEventSent(_ context.Context, htx, id string, eventID int64) error {
	s.sentEvents[id] = true
	return nil
}

func (s *fakeStore) MarkEventFailed(_ context.Context, htx, id, reason string) error { return nil }

type fakeAudit struct {
	who         Caller
	op, subject string
	details     map[string]any
}

type fakeNotice struct {
	who Caller
	n   Notification
}

type fakeEmit struct {
	topic, subject string
	payload        map[string]any
}

type fakeCore struct {
	households     []Household
	failHouseholds error
	audits         []fakeAudit
	failAudit      error
	emitted        []fakeEmit
	failEmit       error
	notices        []fakeNotice
	failNotify     func(n Notification) error
	reads          map[string]func(q url.Values) (any, error) // "provider/name" to the provider's answer
	readCalls      []string
}

func (c *fakeCore) Emit(_ context.Context, who Caller, topic, subject string, payload map[string]any) (int64, error) {
	if c.failEmit != nil {
		return 0, c.failEmit
	}
	c.emitted = append(c.emitted, fakeEmit{topic, subject, payload})
	return int64(len(c.emitted)), nil
}

func (c *fakeCore) Notify(_ context.Context, who Caller, n Notification) error {
	if c.failNotify != nil {
		if err := c.failNotify(n); err != nil {
			return err
		}
	}
	c.notices = append(c.notices, fakeNotice{who, n})
	return nil
}

func (c *fakeCore) Read(_ context.Context, who Caller, provider, name string, query url.Values, out any) error {
	c.readCalls = append(c.readCalls, provider+"/"+name+"?"+query.Encode()+" htx="+who.Htx)
	handler := c.reads[provider+"/"+name]
	if handler == nil {
		return &CoreError{Status: 403, Code: "APP_NOT_ENABLED"}
	}
	answer, err := handler(query)
	if err != nil {
		return err
	}
	raw, _ := json.Marshal(answer)
	return json.Unmarshal(raw, out)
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
