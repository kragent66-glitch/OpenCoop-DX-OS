// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
)

// Sending the events of part 5. The store wrote them with what they are about; here they go to the core, oldest first.
// A page sends what its own write produced right after the commit, and the orchard-and-cold-watch worker sends what is
// left every 30 minutes, so an event the core could not take (down, or over its 300 events an hour) goes later. The
// core delivers it at least once to every destination the operator subscribed (./dxos events subscribe), which tell
// repeats apart by the subject: one subject per topic (ticket:<id>, ticket:<id>:void, lighting:<id>).

const eventsPerFlush = 20

// flushEvents sends up to eventsPerFlush unsent events of the cooperative in app mode. It stops at the first failure
// that is not the event's own fault (the core down, a 429 or a 5xx), so the rest wait for the next flush in order.
func (s *Server) flushEvents(ctx context.Context, htx string) (sent int, err error) {
	events, err := s.store.UnsentEvents(ctx, htx, eventsPerFlush)
	if err != nil {
		return 0, err
	}
	for _, e := range events {
		id, err := s.core.Emit(ctx, Caller{Htx: htx}, e.Topic, e.Subject, e.Payload)
		if err == nil {
			if err := s.store.MarkEventSent(ctx, htx, e.ID, id); err != nil {
				return sent, err
			}
			sent++
			continue
		}
		var failure *CoreError
		reason := "the core did not answer"
		if errors.As(err, &failure) {
			reason = fmt.Sprintf("%d %s", failure.Status, failure.Code)
		}
		if markErr := s.store.MarkEventFailed(ctx, htx, e.ID, reason); markErr != nil {
			return sent, markErr
		}
		if !errors.As(err, &failure) || failure.Status == http.StatusTooManyRequests || failure.Status >= 500 {
			return sent, err // try again later, in order
		}
		// Any other 4xx is about this event; the next ones are sent all the same.
		s.logf("event %s %s refused: %s", e.Topic, e.Subject, reason)
	}
	return sent, nil
}

// sendEvents is flushEvents after a page's own write: a failure is logged, never shown, since the write is saved and
// its event will be sent by the worker.
func (s *Server) sendEvents(ctx context.Context, htx string) {
	if _, err := s.flushEvents(ctx, htx); err != nil {
		s.logf("events of %s wait for the worker: %v", htx, err)
	}
}
