// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/json"

	"github.com/jackc/pgx/v5"
)

// The events of part 5 (spec, sections 1.2 and 6). The store writes an event in the same transaction as what it is
// about, so a ticket or a lighting advance is never saved without its event, and never announced without being saved.
// Sending is separate (events.go): the core can be down while the fruit is weighed.

// Topics the plugin sends; the core stores them as app.dragon-fruit.<topic>.
const (
	topicIntakeConfirmed  = "intake.confirmed"
	topicIntakeVoided     = "intake.voided"
	topicLightingAdvanced = "lighting.advanced"
	maxEventAttempts      = 12 // then the event stays unsent, counted on the overview, for a person to look at
)

// OutEvent is one event waiting to be sent, or sent.
type OutEvent struct {
	ID       string
	Topic    string
	Subject  string
	Payload  map[string]any
	Attempts int
}

// EventStore keeps the events to send.
type EventStore interface {
	UnsentEvents(ctx context.Context, htx string, limit int) ([]OutEvent, error) // oldest first, below maxEventAttempts
	MarkEventSent(ctx context.Context, htx, id string, eventID int64) error
	MarkEventFailed(ctx context.Context, htx, id, reason string) error
	StuckEvents(ctx context.Context, htx string) (int, error) // unsent after maxEventAttempts
}

// The payloads hold identifiers and quantities only, never a name or an amount of money: every receiver of a topic
// sees them (docs/miniapps.md, "Sự kiện của plugin"). A receiver reads the amount from the plugin's own records.

func intakeConfirmedPayload(t Ticket) map[string]any {
	return map[string]any{"ticket_id": t.ID, "orchard_id": t.OrchardID, "household_id": t.HouseholdID, "market_code": t.Market,
		"grade_code": t.Grade, "harvested_on": t.HarvestedOn.Format(dateLayout), "weight_kg": t.WeightKg}
}

func lightingAdvancedPayload(l LightingLog) map[string]any {
	return map[string]any{"lighting_id": l.ID, "orchard_id": l.OrchardID, "cycle_id": l.CycleID, "household_id": l.HouseholdID,
		"started_on": l.StartedOn.Format(dateLayout), "nights": l.Nights, "kwh_consumed": l.KWh}
}

const (
	sqlEnqueueEvent = `INSERT INTO pending_events (htx_code, topic, subject, payload) VALUES ($1, $2, $3, $4::jsonb)
ON CONFLICT (htx_code, topic, subject) DO NOTHING`
	sqlUnsentEvents = `SELECT id::text, topic, subject, payload, attempts FROM pending_events
WHERE htx_code = $1 AND sent_at IS NULL AND attempts < $2 ORDER BY created_at, id LIMIT $3`
	sqlMarkEventSent   = `UPDATE pending_events SET sent_at = now(), event_id = $3, last_error = '' WHERE htx_code = $1 AND id = $2::uuid`
	sqlMarkEventFailed = `UPDATE pending_events SET attempts = attempts + 1, last_error = left($3, 200) WHERE htx_code = $1 AND id = $2::uuid`
	sqlStuckEvents     = `SELECT count(*) FROM pending_events WHERE htx_code = $1 AND sent_at IS NULL AND attempts >= $2`
)

var _ = register(sqlEnqueueEvent, sqlUnsentEvents, sqlMarkEventSent, sqlMarkEventFailed, sqlStuckEvents)

// enqueueEvent writes an event inside tx; a subject already announced for the topic is left as it is.
func enqueueEvent(ctx context.Context, tx pgx.Tx, htx, topic, subject string, payload map[string]any) error {
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, sqlEnqueueEvent, htx, topic, subject, string(raw))
	return err
}

func (s *PgStore) UnsentEvents(ctx context.Context, htx string, limit int) ([]OutEvent, error) {
	rows, err := s.pool.Query(ctx, sqlUnsentEvents, htx, maxEventAttempts, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (OutEvent, error) {
		var e OutEvent
		err := row.Scan(&e.ID, &e.Topic, &e.Subject, &e.Payload, &e.Attempts)
		return e, err
	})
}

func (s *PgStore) MarkEventSent(ctx context.Context, htx, id string, eventID int64) error {
	_, err := s.pool.Exec(ctx, sqlMarkEventSent, htx, id, eventID)
	return err
}

func (s *PgStore) MarkEventFailed(ctx context.Context, htx, id, reason string) error {
	_, err := s.pool.Exec(ctx, sqlMarkEventFailed, htx, id, reason)
	return err
}

func (s *PgStore) StuckEvents(ctx context.Context, htx string) (int, error) {
	var n int
	err := s.pool.QueryRow(ctx, sqlStuckEvents, htx, maxEventAttempts).Scan(&n)
	return n, err
}

