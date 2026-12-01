// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
)

// The in-memory EventStore of the tests, and the event part of the fake core. Like the real table, one event per
// (topic, subject) and cooperative.

type fakeEvent struct {
	OutEvent
	htx     string
	sentID  int64
	sent    bool
	lastErr string
}

func (s *fakeStore) enqueue(htx, topic, subject string, payload map[string]any) {
	for _, e := range s.events {
		if e.htx == htx && e.Topic == topic && e.Subject == subject {
			return
		}
	}
	s.events = append(s.events, &fakeEvent{OutEvent: OutEvent{ID: s.id(), Topic: topic, Subject: subject, Payload: payload}, htx: htx})
}

func (s *fakeStore) UnsentEvents(_ context.Context, htx string, limit int) ([]OutEvent, error) {
	var out []OutEvent
	for _, e := range s.events {
		if e.htx == htx && !e.sent && e.Attempts < maxEventAttempts && len(out) < limit {
			out = append(out, e.OutEvent)
		}
	}
	return out, nil
}

func (s *fakeStore) find(htx, id string) *fakeEvent {
	for _, e := range s.events {
		if e.htx == htx && e.ID == id {
			return e
		}
	}
	return nil
}

func (s *fakeStore) MarkEventSent(_ context.Context, htx, id string, eventID int64) error {
	if e := s.find(htx, id); e != nil {
		e.sent, e.sentID = true, eventID
	}
	return nil
}

func (s *fakeStore) MarkEventFailed(_ context.Context, htx, id, reason string) error {
	if e := s.find(htx, id); e != nil {
		e.Attempts++
		e.lastErr = reason
	}
	return nil
}

func (s *fakeStore) StuckEvents(_ context.Context, htx string) (int, error) {
	n := 0
	for _, e := range s.events {
		if e.htx == htx && !e.sent && e.Attempts >= maxEventAttempts {
			n++
		}
	}
	return n, nil
}

type emitted struct {
	who            Caller
	topic, subject string
	payload        map[string]any
}

func (c *fakeCore) Emit(_ context.Context, who Caller, topic, subject string, payload map[string]any) (int64, error) {
	if c.failEmit != nil {
		if err := c.failEmit(subject); err != nil {
			return 0, err
		}
	}
	c.emitted = append(c.emitted, emitted{who, topic, subject, payload})
	return int64(1000 + len(c.emitted)), nil
}
