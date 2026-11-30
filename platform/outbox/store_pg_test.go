// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Runs the PgStore against a throwaway PostgreSQL built like the stack's (init scripts, prisma migrate, init scripts),
// and only when OUTBOX_TEST_DB_URL is set; scripts/db-integration.sh sets it. It writes rows and never cleans up.
func pgStore(t *testing.T) (*PgStore, *pgxpool.Pool) {
	t.Helper()
	raw := os.Getenv("OUTBOX_TEST_DB_URL")
	if raw == "" {
		t.Skip("OUTBOX_TEST_DB_URL is not set")
	}
	if u, err := url.Parse(raw); err != nil || (u.Hostname() != "127.0.0.1" && u.Hostname() != "localhost") {
		t.Fatal("OUTBOX_TEST_DB_URL must point at 127.0.0.1 or localhost: this test writes rows")
	}
	ctx := context.Background()
	store, err := NewPgStore(ctx, raw, "test")
	if err != nil {
		t.Fatal(err)
	}
	pool, err := pgxpool.New(ctx, raw)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close(); pool.Close() })
	return store, pool
}

// emit inserts one committed event (its own transaction) and returns it.
func emit(t *testing.T, pool *pgxpool.Pool, topic string, htx *string) Event {
	t.Helper()
	return insertEvent(t, context.Background(), pool, topic, htx)
}

type queryer interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func insertEvent(t *testing.T, ctx context.Context, q queryer, topic string, htx *string) Event {
	t.Helper()
	ev := Event{HtxCode: htx, Topic: topic}
	var txid string
	err := q.QueryRow(ctx, `INSERT INTO core.outbox (htx_code, topic, payload) VALUES ($1, $2, '{"k":"v"}') RETURNING id, txid::text`, htx, topic).Scan(&ev.ID, &txid)
	if err != nil {
		t.Fatal(err)
	}
	if ev.Txid, err = strconv.ParseUint(txid, 10, 64); err != nil {
		t.Fatal(err)
	}
	return ev
}

func TestPGCursorStartsAtTheNewestEventAndNeverMovesBack(t *testing.T) {
	store, pool := pgStore(t)
	ctx := context.Background()
	topic := fmt.Sprintf("test.cursor%d.made", time.Now().UnixNano())
	before := emit(t, pool, topic, nil)
	consumer := fmt.Sprintf("pg-cursor-%d", time.Now().UnixNano())
	c, err := store.Cursor(ctx, consumer)
	if err != nil || c.LastID < before.ID || c.Attempts != 0 || c.NextAttemptAt != nil {
		t.Fatalf("cursor = %+v, %v", c, err)
	}
	if ev, ok, _ := store.NextEvent(ctx, c, topic); ok {
		t.Fatalf("a new consumer was given history: %+v", ev)
	}
	after := emit(t, pool, topic, nil)
	if err := store.Advance(ctx, consumer, after); err != nil {
		t.Fatal(err)
	}
	if err := store.Advance(ctx, consumer, before); err != nil { // an older position must not pull it back
		t.Fatal(err)
	}
	if c, _ = store.Cursor(ctx, consumer); c.LastID != after.ID || c.LastTxid != after.Txid {
		t.Fatalf("cursor = %+v, want (%d, %d)", c, after.Txid, after.ID)
	}
}

func TestPGNextEventPatternAndOrder(t *testing.T) {
	store, pool := pgStore(t)
	ctx := context.Background()
	stamp := time.Now().UnixNano()
	tc := "TC"
	a := emit(t, pool, fmt.Sprintf("test.n%d.one", stamp), &tc)
	b := emit(t, pool, fmt.Sprintf("test.n%d.two", stamp), nil)
	prefix := fmt.Sprintf("test.n%d.*", stamp)
	zero := Cursor{LastTxid: a.Txid, LastID: a.ID - 1}

	ev, ok, err := store.NextEvent(ctx, zero, prefix)
	if err != nil || !ok || ev.ID != a.ID || ev.Txid != a.Txid || ev.HtxCode == nil || *ev.HtxCode != "TC" || string(ev.Payload) != `{"k": "v"}` {
		t.Fatalf("prefix: %+v %v %v", ev, ok, err)
	}
	if ev, ok, _ = store.NextEvent(ctx, Cursor{LastTxid: a.Txid, LastID: a.ID}, prefix); !ok || ev.ID != b.ID || ev.HtxCode != nil {
		t.Fatalf("next after a: %+v %v", ev, ok)
	}
	if _, ok, _ = store.NextEvent(ctx, zero, fmt.Sprintf("test.n%d.two", stamp)); !ok {
		t.Fatal("the exact pattern did not match")
	}
	if _, ok, _ = store.NextEvent(ctx, Cursor{LastTxid: b.Txid, LastID: b.ID}, prefix); ok {
		t.Fatal("an event after the last one was returned")
	}
	// '%' and '_' in a pattern are plain characters, not wildcards.
	if _, ok, _ = store.NextEvent(ctx, zero, fmt.Sprintf("test.n%d.%%*", stamp)); ok {
		t.Fatal("a LIKE wildcard matched")
	}
}

// The reason for (txid, id): A inserts first (lower id) and commits last, B inserts second and commits first. While A is
// open, nothing may move the cursor past A's position; after A commits, A is read; every event is read exactly once.
func TestPGAnEventThatCommitsLateIsNeverPassed(t *testing.T) {
	store, pool := pgStore(t)
	ctx := context.Background()
	topic := fmt.Sprintf("test.late%d.made", time.Now().UnixNano())
	consumer := fmt.Sprintf("pg-late-%d", time.Now().UnixNano())
	cur, err := store.Cursor(ctx, consumer)
	if err != nil {
		t.Fatal(err)
	}
	var read []int64
	drain := func() {
		for {
			ev, ok, err := store.NextEvent(ctx, cur, topic)
			if err != nil {
				t.Fatal(err)
			}
			if !ok {
				return
			}
			read = append(read, ev.ID)
			if err := store.Advance(ctx, consumer, ev); err != nil {
				t.Fatal(err)
			}
			cur = Cursor{LastTxid: ev.Txid, LastID: ev.ID}
		}
	}

	txA, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer txA.Rollback(ctx)                    //nolint:errcheck // no-op after Commit
	a := insertEvent(t, ctx, txA, topic, nil)  // lower id, still open
	b := insertEvent(t, ctx, pool, topic, nil) // higher id, committed at once
	if a.ID >= b.ID {
		t.Fatalf("setup: a=%d b=%d", a.ID, b.ID)
	}

	drain() // A is open: whatever is read must not hide A
	for _, id := range read {
		if id == a.ID {
			t.Fatal("an uncommitted event was read")
		}
	}
	if err := txA.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	drain()
	got := map[int64]int{}
	for _, id := range read {
		got[id]++
	}
	if len(got) != 2 || got[a.ID] != 1 || got[b.ID] != 1 {
		t.Fatalf("read %v, want %d and %d exactly once each", read, a.ID, b.ID)
	}
}

func TestPGFailRecordsFailureAlertAndMovesCursorOnce(t *testing.T) {
	store, pool := pgStore(t)
	ctx := context.Background()
	lb := "LB"
	ev := emit(t, pool, "test.fail.made", &lb)
	consumer := fmt.Sprintf("pg-fail-%d", time.Now().UnixNano())
	if _, err := store.Cursor(ctx, consumer); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE core.outbox_cursors SET last_txid = $2::text::xid8, last_id = $3 WHERE consumer = $1`, consumer, strconv.FormatUint(ev.Txid, 10), ev.ID-1); err != nil {
		t.Fatal(err)
	}
	if err := store.RecordAttempt(ctx, consumer, 2, time.Now().Add(time.Hour), "HTTP 422"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ { // a second call (a retry after a lost answer) changes nothing more
		if err := store.Fail(ctx, consumer, ev, 3, Permanent, 422, `Post "http://n8n:5678/x": HTTP 422`); err != nil {
			t.Fatal(err)
		}
	}
	var attempts int
	var class string
	var status int
	if err := pool.QueryRow(ctx, `SELECT attempts, error_class, status_code FROM core.outbox_failures WHERE consumer = $1 AND outbox_id = $2`, consumer, ev.ID).
		Scan(&attempts, &class, &status); err != nil || attempts != 3 || class != "permanent" || status != 422 {
		t.Fatalf("failure = %d %s %d, %v", attempts, class, status, err)
	}
	var alerts int
	var detail string
	if err := pool.QueryRow(ctx, `SELECT count(*), coalesce(max(detail), '') FROM platform.system_alerts WHERE source = 'outbox' AND htx_code = 'LB' AND notified_at IS NULL AND title LIKE '%' || $1`, consumer).Scan(&alerts, &detail); err != nil || alerts != 1 {
		t.Fatalf("alerts = %d, %v: an event of a cooperative alerts its managers", alerts, err)
	}
	if strings.Contains(detail, "http") || !strings.Contains(detail, "422") {
		t.Fatalf("detail %q: the class and status, never raw error text", detail)
	}
	c, _ := store.Cursor(ctx, consumer)
	if c.LastID != ev.ID || c.LastTxid != ev.Txid || c.Attempts != 0 || c.NextAttemptAt != nil {
		t.Fatalf("cursor = %+v", c)
	}
}

func TestPGAlertHeartbeatAndSubscriptions(t *testing.T) {
	store, pool := pgStore(t)
	ctx := context.Background()
	title := fmt.Sprintf("test alert %d", time.Now().UnixNano())
	if err := store.Alert(ctx, nil, title, "detail"); err != nil {
		t.Fatal(err)
	}
	var n int
	// No cooperative: recorded as already notified, so no manager of any cooperative gets a message.
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM platform.system_alerts WHERE source = 'outbox' AND htx_code IS NULL AND notified_at IS NOT NULL AND title = $1`, title).Scan(&n); err != nil || n != 1 {
		t.Fatalf("alert rows = %d, %v", n, err)
	}
	for i := 0; i < 2; i++ {
		if err := store.Heartbeat(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM platform.service_heartbeats WHERE service = 'dxos-outbox' AND version = 'test'`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("heartbeat rows = %d, %v", n, err)
	}
	on, off := fmt.Sprintf("pg-on-%d", time.Now().UnixNano()), fmt.Sprintf("pg-off-%d", time.Now().UnixNano())
	for name, enabled := range map[string]bool{on: true, off: false} {
		if _, err := pool.Exec(ctx, `INSERT INTO core.outbox_subscriptions (name, topic_pattern, target_url, enabled) VALUES ($1, 'core.*', 'http://n8n:5678/x', $2)`, name, enabled); err != nil {
			t.Fatal(err)
		}
	}
	subs, err := store.Subscriptions(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var sawOn, sawOff bool
	for _, s := range subs {
		sawOn = sawOn || s.Name == on
		sawOff = sawOff || s.Name == off
	}
	if !sawOn || sawOff {
		t.Fatalf("enabled=%v disabled=%v", sawOn, sawOff)
	}
}
