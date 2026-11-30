// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// settleWindow: an event is delivered only once it is this old. Ids come from a sequence and commits can land out of
// order, so a lower id may become visible after a higher one; the cursor must not pass it before that. A business
// transaction that stays open longer than this between its start and its commit could still be missed (known limit).
const settleWindow = time.Second

// Event is one row of core.outbox.
type Event struct {
	ID         int64
	OccurredAt time.Time
	HtxCode    *string
	Topic      string
	Subject    *string
	Payload    json.RawMessage
}

// Subscription is one row of core.outbox_subscriptions; its name is also its cursor consumer.
type Subscription struct {
	Name, TopicPattern, TargetURL string
}

// Cursor is the position of one consumer, with the retry state of the event it is stuck on.
type Cursor struct {
	LastID        int64
	Attempts      int
	NextAttemptAt *time.Time
}

// Store is everything the dispatcher needs from the database.
type Store interface {
	Subscriptions(ctx context.Context) ([]Subscription, error)
	// Cursor returns the consumer's cursor; a consumer without one starts after the newest event (no history replay).
	Cursor(ctx context.Context, consumer string) (Cursor, error)
	// NextEvent is the first settled event after afterID whose topic matches the pattern.
	NextEvent(ctx context.Context, afterID int64, pattern string) (Event, bool, error)
	Advance(ctx context.Context, consumer string, id int64) error
	RecordAttempt(ctx context.Context, consumer string, attempts int, next time.Time, lastErr string) error
	// Fail gives up on an event: failure row, system alert and cursor move in one transaction.
	Fail(ctx context.Context, consumer string, ev Event, attempts int, class ErrorClass, status int, lastErr string) error
	Alert(ctx context.Context, htxCode *string, title, detail string) error
	Heartbeat(ctx context.Context) error
}

// PgStore is the Store on PostgreSQL. It connects as the owner role, like the web.
type PgStore struct {
	pool    *pgxpool.Pool
	version string
}

func NewPgStore(ctx context.Context, dbURL, version string) (*PgStore, error) {
	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		return nil, err
	}
	return &PgStore{pool: pool, version: version}, nil
}

func (s *PgStore) Close() { s.pool.Close() }

func (s *PgStore) Subscriptions(ctx context.Context) ([]Subscription, error) {
	rows, err := s.pool.Query(ctx, `SELECT name, topic_pattern, target_url FROM core.outbox_subscriptions WHERE enabled ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var subs []Subscription
	for rows.Next() {
		var sub Subscription
		if err := rows.Scan(&sub.Name, &sub.TopicPattern, &sub.TargetURL); err != nil {
			return nil, err
		}
		subs = append(subs, sub)
	}
	return subs, rows.Err()
}

func (s *PgStore) Cursor(ctx context.Context, consumer string) (Cursor, error) {
	if _, err := s.pool.Exec(ctx, `INSERT INTO core.outbox_cursors (consumer, last_id)
		VALUES ($1, coalesce((SELECT max(id) FROM core.outbox), 0)) ON CONFLICT (consumer) DO NOTHING`, consumer); err != nil {
		return Cursor{}, err
	}
	var c Cursor
	err := s.pool.QueryRow(ctx, `SELECT last_id, attempts, next_attempt_at FROM core.outbox_cursors WHERE consumer = $1`, consumer).
		Scan(&c.LastID, &c.Attempts, &c.NextAttemptAt)
	return c, err
}

// splitPattern turns a topic pattern into the value and mode of the query: exact topic, or prefix (pattern ends in '*').
func splitPattern(pattern string) (value string, isPrefix bool) {
	if prefix, ok := strings.CutSuffix(pattern, "*"); ok {
		return prefix, true
	}
	return pattern, false
}

func (s *PgStore) NextEvent(ctx context.Context, afterID int64, pattern string) (Event, bool, error) {
	value, isPrefix := splitPattern(pattern)
	var ev Event
	err := s.pool.QueryRow(ctx, `SELECT id, occurred_at, htx_code, topic, subject, payload FROM core.outbox
		WHERE id > $1 AND occurred_at < now() - make_interval(secs => $4)
		  AND ((NOT $3 AND topic = $2) OR ($3 AND starts_with(topic, $2)))
		ORDER BY id LIMIT 1`, afterID, value, isPrefix, settleWindow.Seconds()).
		Scan(&ev.ID, &ev.OccurredAt, &ev.HtxCode, &ev.Topic, &ev.Subject, &ev.Payload)
	if errors.Is(err, pgx.ErrNoRows) {
		return Event{}, false, nil
	}
	return ev, err == nil, err
}

func (s *PgStore) Advance(ctx context.Context, consumer string, id int64) error {
	_, err := s.pool.Exec(ctx, `UPDATE core.outbox_cursors SET last_id = $2, attempts = 0, next_attempt_at = NULL, last_error = NULL,
		updated_at = now() WHERE consumer = $1 AND last_id < $2`, consumer, id)
	return err
}

func (s *PgStore) RecordAttempt(ctx context.Context, consumer string, attempts int, next time.Time, lastErr string) error {
	_, err := s.pool.Exec(ctx, `UPDATE core.outbox_cursors SET attempts = $2, next_attempt_at = $3, last_error = $4, updated_at = now()
		WHERE consumer = $1`, consumer, attempts, next, lastErr)
	return err
}

func (s *PgStore) Fail(ctx context.Context, consumer string, ev Event, attempts int, class ErrorClass, status int, lastErr string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck // a no-op after Commit
	var statusArg any
	if status != 0 {
		statusArg = status
	}
	if _, err = tx.Exec(ctx, `INSERT INTO core.outbox_failures (consumer, outbox_id, attempts, error_class, status_code, last_error)
		VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (consumer, outbox_id) DO NOTHING`,
		consumer, ev.ID, attempts, class.String(), statusArg, lastErr); err != nil {
		return err
	}
	title := "Sự kiện không giao được cho " + consumer
	detail := fmt.Sprintf("Sự kiện #%d (%s) bị bỏ qua sau %d lần thử, lỗi %s. %s", ev.ID, ev.Topic, attempts, class, lastErr)
	if _, err = tx.Exec(ctx, `INSERT INTO platform.system_alerts (source, htx_code, title, detail) VALUES ('outbox', $1, $2, $3)`,
		ev.HtxCode, title, truncate(detail, 500)); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, `UPDATE core.outbox_cursors SET last_id = greatest(last_id, $2), attempts = 0, next_attempt_at = NULL,
		last_error = $3, updated_at = now() WHERE consumer = $1`, consumer, ev.ID, lastErr); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *PgStore) Alert(ctx context.Context, htxCode *string, title, detail string) error {
	_, err := s.pool.Exec(ctx, `INSERT INTO platform.system_alerts (source, htx_code, title, detail) VALUES ('outbox', $1, $2, $3)`,
		htxCode, truncate(title, 200), truncate(detail, 500))
	return err
}

func (s *PgStore) Heartbeat(ctx context.Context) error {
	_, err := s.pool.Exec(ctx, `INSERT INTO platform.service_heartbeats (service, last_seen_at, version) VALUES ('dxos-outbox', now(), $1)
		ON CONFLICT (service) DO UPDATE SET last_seen_at = now(), version = EXCLUDED.version`, s.version)
	return err
}

func truncate(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}
