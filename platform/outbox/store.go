// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Event is one row of core.outbox. Txid is the inserting transaction (xid8). Ids come from a sequence and commits land out of
// id order, so a reader passes a row only when every transaction below its txid has ended, and reads in (Txid, ID) order.
type Event struct {
	Txid       uint64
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

// Cursor is the position of one consumer, the pair (LastTxid, LastID), with the retry state of the event it is stuck on.
type Cursor struct {
	LastTxid      uint64
	LastID        int64
	Attempts      int
	NextAttemptAt *time.Time
}

// Store is everything the dispatcher needs from the database.
type Store interface {
	Subscriptions(ctx context.Context) ([]Subscription, error)
	// Cursor returns the consumer's cursor; a consumer without one starts after the newest event (no history replay).
	Cursor(ctx context.Context, consumer string) (Cursor, error)
	// NextEvent is the first event after the cursor, in (txid, id) order, whose topic matches the pattern and whose transaction
	// is below the oldest running one (so no event can still appear before it).
	NextEvent(ctx context.Context, after Cursor, pattern string) (Event, bool, error)
	Advance(ctx context.Context, consumer string, ev Event) error
	RecordAttempt(ctx context.Context, consumer string, attempts int, next time.Time, lastErr string) error
	// Fail gives up on an event: failure row, system alert and cursor move in one transaction.
	Fail(ctx context.Context, consumer string, ev Event, attempts int, class ErrorClass, status int, lastErr string) error
	// Alert writes a platform alert. With a cooperative it reaches that cooperative's managers; without one it is only recorded.
	Alert(ctx context.Context, htxCode *string, title, detail string) error
	Heartbeat(ctx context.Context) error
}

// PgStore is the Store on PostgreSQL. It connects as the owner role, like the web.
type PgStore struct {
	pool    *pgxpool.Pool
	version string
}

// NewPgStore keeps the pool small (three connections) unless the URL says pool_max_conns: the default follows the host's CPUs,
// not this container's, and the database is small.
func NewPgStore(ctx context.Context, dbURL, version string) (*PgStore, error) {
	cfg, err := pgxpool.ParseConfig(dbURL)
	if err != nil {
		return nil, err
	}
	if !strings.Contains(dbURL, "pool_max_conns") {
		cfg.MaxConns = 3
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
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
	// A new consumer starts after the newest settled event: no history replay, and nothing still in flight is passed.
	if _, err := s.pool.Exec(ctx, `INSERT INTO core.outbox_cursors (consumer, last_txid, last_id)
		SELECT $1, coalesce(n.txid, '0'::xid8), coalesce(n.id, 0) FROM (SELECT 1) one
		LEFT JOIN LATERAL (SELECT txid, id FROM core.outbox WHERE txid < pg_snapshot_xmin(pg_current_snapshot())
		                   ORDER BY txid DESC, id DESC LIMIT 1) n ON true
		ON CONFLICT (consumer) DO NOTHING`, consumer); err != nil {
		return Cursor{}, err
	}
	var c Cursor
	var txid string
	err := s.pool.QueryRow(ctx, `SELECT last_txid::text, last_id, attempts, next_attempt_at FROM core.outbox_cursors WHERE consumer = $1`, consumer).
		Scan(&txid, &c.LastID, &c.Attempts, &c.NextAttemptAt)
	if err != nil {
		return Cursor{}, err
	}
	c.LastTxid, err = strconv.ParseUint(txid, 10, 64)
	return c, err
}

// splitPattern turns a topic pattern into the value and mode of the query: exact topic, or prefix (pattern ends in '*').
func splitPattern(pattern string) (value string, isPrefix bool) {
	if prefix, ok := strings.CutSuffix(pattern, "*"); ok {
		return prefix, true
	}
	return pattern, false
}

func (s *PgStore) NextEvent(ctx context.Context, after Cursor, pattern string) (Event, bool, error) {
	value, isPrefix := splitPattern(pattern)
	var ev Event
	var txid string
	err := s.pool.QueryRow(ctx, `SELECT txid::text, id, occurred_at, htx_code, topic, subject, payload FROM core.outbox
		WHERE (txid, id) > ($1::text::xid8, $2::bigint) AND txid < pg_snapshot_xmin(pg_current_snapshot())
		  AND ((NOT $4 AND topic = $3) OR ($4 AND starts_with(topic, $3)))
		ORDER BY txid, id LIMIT 1`, strconv.FormatUint(after.LastTxid, 10), after.LastID, value, isPrefix).
		Scan(&txid, &ev.ID, &ev.OccurredAt, &ev.HtxCode, &ev.Topic, &ev.Subject, &ev.Payload)
	if errors.Is(err, pgx.ErrNoRows) {
		return Event{}, false, nil
	}
	if err != nil {
		return Event{}, false, err
	}
	ev.Txid, err = strconv.ParseUint(txid, 10, 64)
	return ev, err == nil, err
}

// moveCursor: forward only, as the pair (txid, id).
const moveCursor = `UPDATE core.outbox_cursors SET last_txid = $2::text::xid8, last_id = $3, attempts = 0, next_attempt_at = NULL,
	last_error = $4, updated_at = now() WHERE consumer = $1 AND (last_txid, last_id) < ($2::text::xid8, $3::bigint)`

func (s *PgStore) Advance(ctx context.Context, consumer string, ev Event) error {
	_, err := s.pool.Exec(ctx, moveCursor, consumer, strconv.FormatUint(ev.Txid, 10), ev.ID, nil)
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
	inserted, err := tx.Exec(ctx, `INSERT INTO core.outbox_failures (consumer, outbox_id, attempts, error_class, status_code, last_error)
		VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (consumer, outbox_id) DO NOTHING`,
		consumer, ev.ID, attempts, class.String(), statusArg, lastErr)
	if err != nil {
		return err
	}
	if inserted.RowsAffected() == 0 { // already recorded (a repeated call): the alert exists too
		if _, err = tx.Exec(ctx, moveCursor, consumer, strconv.FormatUint(ev.Txid, 10), ev.ID, lastErr); err != nil {
			return err
		}
		return tx.Commit(ctx)
	}
	// The alert reaches managers: the subscription, the event, the class and the status; never the raw error text (URLs).
	title := "Sự kiện không giao được cho " + consumer
	reply := "không có phản hồi"
	if status != 0 {
		reply = "mã " + strconv.Itoa(status)
	}
	detail := fmt.Sprintf("Sự kiện #%d (%s) bị bỏ qua sau %d lần thử: lỗi %s, %s.", ev.ID, ev.Topic, attempts, class, reply)
	if _, err = tx.Exec(ctx, insertAlert, ev.HtxCode, title, truncate(detail, 500)); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, moveCursor, consumer, strconv.FormatUint(ev.Txid, 10), ev.ID, lastErr); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// An alert without a cooperative would go to the managers of every cooperative (TelegramNotifier), so it is stored as
// already notified: recorded for the operator, sent to nobody.
const insertAlert = `INSERT INTO platform.system_alerts (source, htx_code, title, detail, notified_at)
	VALUES ('outbox', $1::text, $2, $3, CASE WHEN $1::text IS NULL THEN now() END)`

func (s *PgStore) Alert(ctx context.Context, htxCode *string, title, detail string) error {
	_, err := s.pool.Exec(ctx, insertAlert, htxCode, truncate(title, 200), truncate(detail, 500))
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
