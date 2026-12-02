// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// dxos-outbox delivers the events of core.outbox to the registered targets (n8n, the web) with the retry rule of the
// platform. Settings come from the environment: DXOS_DB_URL, DXOS_OUTBOX_ALLOWED_HOSTS (operator-only, default
// "n8n,web"), DXOS_OUTBOX_VERSION. `dxos-outbox healthcheck` is the container health check (the image has no shell).
package main

import (
	"context"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
)

const heartbeatFile = "/tmp/dxos-outbox.heartbeat"

func main() {
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		os.Exit(healthcheck(heartbeatFile, time.Now()))
	}
	dbURL := os.Getenv("DXOS_DB_URL")
	if dbURL == "" {
		log.Fatal("DXOS_DB_URL is not set")
	}
	version := os.Getenv("DXOS_OUTBOX_VERSION")
	if version == "" {
		version = "local"
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	store, err := NewPgStore(ctx, dbURL, version)
	if err != nil {
		log.Fatalf("database: %v", err)
	}
	defer store.Close()
	allowed := ParseAllowedHosts(os.Getenv("DXOS_OUTBOX_ALLOWED_HOSTS"))
	log.Printf("dxos-outbox %s starting, allowed target hosts: %v", version, allowed)

	wake := make(chan struct{}, 1)
	go listen(ctx, dialPg(dbURL), 5*time.Second, wake)

	lastBeat := time.Time{}
	tick := func() {
		touch(heartbeatFile)
		if time.Since(lastBeat) >= 30*time.Second {
			if err := store.Heartbeat(ctx); err != nil {
				log.Printf("heartbeat: %v", err)
			} else {
				lastBeat = time.Now()
			}
		}
	}
	d := NewDispatcher(store, realClock{}, allowed)
	d.Secret = os.Getenv("DXOS_OUTBOX_SECRET")
	d.Run(ctx, wake, tick)
}

// listener is one LISTEN connection; the tests replace it.
type listener interface {
	WaitForNotification(ctx context.Context) error
	Close()
}

type pgListener struct{ conn *pgx.Conn }

func (l pgListener) WaitForNotification(ctx context.Context) error {
	_, err := l.conn.WaitForNotification(ctx)
	return err
}
func (l pgListener) Close() { l.conn.Close(context.Background()) }

func dialPg(dbURL string) func(context.Context) (listener, error) {
	return func(ctx context.Context) (listener, error) {
		conn, err := pgx.Connect(ctx, dbURL)
		if err != nil {
			return nil, err
		}
		if _, err := conn.Exec(ctx, "LISTEN core_outbox"); err != nil {
			conn.Close(context.Background())
			return nil, err
		}
		return pgListener{conn}, nil
	}
}

// listen turns every core_outbox notification into a wake-up and reconnects after a lost connection, waiting `retry` between
// tries; the poll of the dispatcher covers the gap.
func listen(ctx context.Context, dial func(context.Context) (listener, error), retry time.Duration, wake chan<- struct{}) {
	for ctx.Err() == nil {
		if err := listenOnce(ctx, dial, wake); err != nil && ctx.Err() == nil {
			log.Printf("listen: %v", err)
		}
		select {
		case <-ctx.Done():
		case <-time.After(retry):
		}
	}
}

func listenOnce(ctx context.Context, dial func(context.Context) (listener, error), wake chan<- struct{}) error {
	l, err := dial(ctx)
	if err != nil {
		return err
	}
	defer l.Close()
	for {
		if err := l.WaitForNotification(ctx); err != nil {
			return err
		}
		select {
		case wake <- struct{}{}:
		default:
		}
	}
}

func touch(path string) {
	now := time.Now()
	if err := os.Chtimes(path, now, now); err != nil {
		if f, err := os.Create(path); err == nil {
			f.Close()
		}
	}
}

// healthcheck: 0 while the poll loop touched the heartbeat file in the last minute.
func healthcheck(path string, now time.Time) int {
	info, err := os.Stat(path)
	if err != nil || now.Sub(info.ModTime()) > time.Minute {
		return 1
	}
	return 0
}
