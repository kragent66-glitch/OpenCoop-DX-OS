// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/json"

	"github.com/jackc/pgx/v5"
)

// The events coop-finance sends. The store writes one in the same transaction as the delivery or the repayment it is about, so a
// disbursement is never saved without its event nor announced without being saved. Sending is separate (events.go).

// Topics the plugin sends; the core stores them as app.coop-finance.<topic>.
const (
	topicLoanDisbursed = "loan.disbursed"
	topicLoanRepaid    = "loan.repaid"
	maxEventAttempts   = 12 // then the event stays unsent, for a person to look at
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
}

// The payloads hold identifiers and a physical quantity only, never a name or an amount of money: every receiver of a topic sees
// them. A receiver asks this app for the amount through the core (reads.go).

func disbursedPayload(d Delivery, c Contract) map[string]any {
	return map[string]any{"delivery_id": d.ID, "contract_id": c.ID, "household_id": c.HouseholdID, "season_code": c.SeasonCode, "quantity": d.Quantity}
}

func repaidPayload(r Repayment, c Contract) map[string]any {
	return map[string]any{"repayment_id": r.ID, "contract_id": c.ID, "household_id": c.HouseholdID, "season_code": c.SeasonCode}
}

const (
	sqlEnqueueEvent = `INSERT INTO pending_events (htx_code, topic, subject, payload) VALUES ($1, $2, $3, $4::jsonb)
ON CONFLICT (htx_code, topic, subject) DO NOTHING`
	sqlUnsentEvents = `SELECT id::text, topic, subject, payload, attempts FROM pending_events
WHERE htx_code = $1 AND sent_at IS NULL AND attempts < $2 ORDER BY created_at, id LIMIT $3`
	sqlMarkEventSent   = `UPDATE pending_events SET sent_at = now(), event_id = $3, last_error = '' WHERE htx_code = $1 AND id = $2::uuid`
	sqlMarkEventFailed = `UPDATE pending_events SET attempts = attempts + 1, last_error = left($3, 200) WHERE htx_code = $1 AND id = $2::uuid`
)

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
