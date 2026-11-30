// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"testing"
	"time"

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

// emit inserts an event that is already settled (older than the settle window), or one that is brand new.
func emit(t *testing.T, pool *pgxpool.Pool, topic string, htx *string, age time.Duration) int64 {
	t.Helper()
	var id int64
	err := pool.QueryRow(context.Background(), `INSERT INTO core.outbox (occurred_at, htx_code, topic, payload)
		VALUES (now() - make_interval(secs => $3), $1, $2, '{"k":"v"}') RETURNING id`, htx, topic, age.Seconds()).Scan(&id)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func TestPGCursorStartsAtTheNewestEventAndNeverMovesBack(t *testing.T) {
	store, pool := pgStore(t)
	ctx := context.Background()
	topic := fmt.Sprintf("test.cursor%d.made", time.Now().UnixNano())
	before := emit(t, pool, topic, nil, time.Minute)
	consumer := fmt.Sprintf("pg-cursor-%d", time.Now().UnixNano())
	c, err := store.Cursor(ctx, consumer)
	if err != nil || c.LastID < before || c.Attempts != 0 || c.NextAttemptAt != nil {
		t.Fatalf("cursor = %+v, %v", c, err)
	}
	after := emit(t, pool, topic, nil, time.Minute)
	if err := store.Advance(ctx, consumer, after); err != nil {
		t.Fatal(err)
	}
	if err := store.Advance(ctx, consumer, before); err != nil { // an older id must not pull it back
		t.Fatal(err)
	}
	if c, _ = store.Cursor(ctx, consumer); c.LastID != after {
		t.Fatalf("last_id = %d, want %d", c.LastID, after)
	}
}

func TestPGNextEventPatternOrderAndSettleWindow(t *testing.T) {
	store, pool := pgStore(t)
	ctx := context.Background()
	stamp := time.Now().UnixNano()
	tc := "TC"
	a := emit(t, pool, fmt.Sprintf("test.n%d.one", stamp), &tc, time.Minute)
	b := emit(t, pool, fmt.Sprintf("test.n%d.two", stamp), nil, time.Minute)
	fresh := emit(t, pool, fmt.Sprintf("test.n%d.one", stamp), &tc, 0)

	ev, ok, err := store.NextEvent(ctx, a-1, fmt.Sprintf("test.n%d.*", stamp))
	if err != nil || !ok || ev.ID != a || ev.HtxCode == nil || *ev.HtxCode != "TC" || string(ev.Payload) != `{"k": "v"}` {
		t.Fatalf("prefix: %+v %v %v", ev, ok, err)
	}
	if ev, ok, _ = store.NextEvent(ctx, a, fmt.Sprintf("test.n%d.*", stamp)); !ok || ev.ID != b || ev.HtxCode != nil {
		t.Fatalf("next after a: %+v %v", ev, ok)
	}
	if ev, ok, _ = store.NextEvent(ctx, a, fmt.Sprintf("test.n%d.one", stamp)); ok {
		t.Fatalf("exact pattern matched %+v, the only candidate (%d) is still inside the settle window", ev, fresh)
	}
	if _, ok, _ = store.NextEvent(ctx, b, fmt.Sprintf("test.n%d.*", stamp)); ok {
		t.Fatal("an event inside the settle window was returned")
	}
	// '%' and '_' in a pattern are plain characters, not wildcards.
	if _, ok, _ = store.NextEvent(ctx, a-1, fmt.Sprintf("test.n%d.%%*", stamp)); ok {
		t.Fatal("a LIKE wildcard matched")
	}
}

func TestPGFailRecordsFailureAlertAndMovesCursorOnce(t *testing.T) {
	store, pool := pgStore(t)
	ctx := context.Background()
	lb := "LB"
	id := emit(t, pool, "test.fail.made", &lb, time.Minute)
	consumer := fmt.Sprintf("pg-fail-%d", time.Now().UnixNano())
	if _, err := store.Cursor(ctx, consumer); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `UPDATE core.outbox_cursors SET last_id = $2 WHERE consumer = $1 RETURNING last_id`, consumer, id-1).Scan(new(int64)); err != nil {
		t.Fatal(err)
	}
	if err := store.RecordAttempt(ctx, consumer, 2, time.Now().Add(time.Hour), "HTTP 422"); err != nil {
		t.Fatal(err)
	}
	ev := Event{ID: id, HtxCode: &lb, Topic: "test.fail.made"}
	for i := 0; i < 2; i++ { // a second call (a retry after a lost answer) changes nothing more
		if err := store.Fail(ctx, consumer, ev, 3, Permanent, 422, "HTTP 422"); err != nil {
			t.Fatal(err)
		}
	}
	var attempts int
	var class string
	var status int
	if err := pool.QueryRow(ctx, `SELECT attempts, error_class, status_code FROM core.outbox_failures WHERE consumer = $1 AND outbox_id = $2`, consumer, id).
		Scan(&attempts, &class, &status); err != nil || attempts != 3 || class != "permanent" || status != 422 {
		t.Fatalf("failure = %d %s %d, %v", attempts, class, status, err)
	}
	var alerts int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM platform.system_alerts WHERE source = 'outbox' AND htx_code = 'LB' AND title LIKE '%' || $1`, consumer).Scan(&alerts); err != nil || alerts < 1 {
		t.Fatalf("alerts = %d, %v", alerts, err)
	}
	c, _ := store.Cursor(ctx, consumer)
	if c.LastID != id || c.Attempts != 0 || c.NextAttemptAt != nil {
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
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM platform.system_alerts WHERE source = 'outbox' AND htx_code IS NULL AND title = $1`, title).Scan(&n); err != nil || n != 1 {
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
