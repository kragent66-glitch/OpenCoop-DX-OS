// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"sync"
	"time"
)

// fakeClock only moves when a test moves it.
type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func newFakeClock() *fakeClock { return &fakeClock{now: time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC)} }

func (c *fakeClock) Now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.now }
func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}
func (c *fakeClock) After(d time.Duration) <-chan time.Time {
	ch := make(chan time.Time, 1)
	ch <- c.Now().Add(d)
	return ch
}

type failureRow struct {
	Consumer  string
	EventID   int64
	Attempts  int
	Class     ErrorClass
	Status    int
	LastError string
}

type alertRow struct {
	HtxCode       *string
	Title, Detail string
}

// memStore is the in-memory Store of the unit tests.
type memStore struct {
	mu           sync.Mutex
	events       []Event
	cursors      map[string]Cursor
	failures     []failureRow
	alerts       []alertRow
	failAdvance  int // the next n Advance calls fail, as a crash between the send and the cursor update would
	advanceCalls int
	failFail     int // the next n Fail calls fail
	subs         []Subscription
}

func newMemStore() *memStore { return &memStore{cursors: map[string]Cursor{}} }

func (s *memStore) add(id int64, htx *string, topic string) {
	s.events = append(s.events, Event{Txid: uint64(id), ID: id, OccurredAt: time.Date(2026, 12, 1, 7, 0, 0, 0, time.UTC), HtxCode: htx, Topic: topic, Payload: []byte(`{"n":1}`)})
}

func (s *memStore) Subscriptions(context.Context) ([]Subscription, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]Subscription(nil), s.subs...), nil
}

func (s *memStore) setSubs(subs ...Subscription) {
	s.mu.Lock()
	s.subs = subs
	s.mu.Unlock()
}

func (s *memStore) Cursor(_ context.Context, consumer string) (Cursor, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.cursors[consumer]
	if !ok { // a new consumer starts at the newest event, like the real store
		for _, e := range s.events {
			if e.Txid > c.LastTxid || (e.Txid == c.LastTxid && e.ID > c.LastID) {
				c.LastTxid, c.LastID = e.Txid, e.ID
			}
		}
		s.cursors[consumer] = c
	}
	return c, nil
}

func (s *memStore) NextEvent(_ context.Context, after Cursor, pattern string) (Event, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var best *Event
	for i := range s.events {
		e := s.events[i]
		later := e.Txid > after.LastTxid || (e.Txid == after.LastTxid && e.ID > after.LastID)
		if later && MatchTopic(pattern, e.Topic) && (best == nil || e.Txid < best.Txid || (e.Txid == best.Txid && e.ID < best.ID)) {
			best = &e
		}
	}
	if best == nil {
		return Event{}, false, nil
	}
	return *best, true, nil
}

func (s *memStore) Advance(_ context.Context, consumer string, ev Event) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.advanceCalls++
	if s.failAdvance > 0 {
		s.failAdvance--
		return errors.New("simulated crash before the cursor update")
	}
	s.cursors[consumer] = Cursor{LastTxid: ev.Txid, LastID: ev.ID}
	return nil
}

func (s *memStore) RecordAttempt(_ context.Context, consumer string, attempts int, next time.Time, lastErr string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	c := s.cursors[consumer]
	c.Attempts, c.NextAttemptAt = attempts, &next
	s.cursors[consumer] = c
	return nil
}

func (s *memStore) Fail(_ context.Context, consumer string, ev Event, attempts int, class ErrorClass, status int, lastErr string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.failFail > 0 {
		s.failFail--
		return errors.New("simulated refusal of the failure insert")
	}
	s.failures = append(s.failures, failureRow{consumer, ev.ID, attempts, class, status, lastErr})
	s.alerts = append(s.alerts, alertRow{ev.HtxCode, "outbox: " + consumer, lastErr})
	s.cursors[consumer] = Cursor{LastTxid: ev.Txid, LastID: ev.ID}
	return nil
}

func (s *memStore) Alert(_ context.Context, htx *string, title, detail string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.alerts = append(s.alerts, alertRow{htx, title, detail})
	return nil
}

func (s *memStore) Heartbeat(context.Context) error { return nil }

func (s *memStore) cursor(consumer string) Cursor {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cursors[consumer]
}

func (s *memStore) cursorOK(consumer string) (Cursor, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.cursors[consumer]
	return c, ok
}
