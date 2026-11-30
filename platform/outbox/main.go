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
	go listen(ctx, dbURL, wake)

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
	NewDispatcher(store, realClock{}, allowed).Run(ctx, wake, tick)
}

// listen turns every core_outbox notification into a wake-up, delayed past the settle window so the event is eligible.
// A lost connection is retried; the poll of the dispatcher covers the gap.
func listen(ctx context.Context, dbURL string, wake chan<- struct{}) {
	for ctx.Err() == nil {
		if err := listenOnce(ctx, dbURL, wake); err != nil && ctx.Err() == nil {
			log.Printf("listen: %v", err)
		}
		select {
		case <-ctx.Done():
		case <-time.After(5 * time.Second):
		}
	}
}

func listenOnce(ctx context.Context, dbURL string, wake chan<- struct{}) error {
	conn, err := pgx.Connect(ctx, dbURL)
	if err != nil {
		return err
	}
	defer conn.Close(context.Background())
	if _, err := conn.Exec(ctx, "LISTEN core_outbox"); err != nil {
		return err
	}
	for {
		if _, err := conn.WaitForNotification(ctx); err != nil {
			return err
		}
		time.AfterFunc(settleWindow+100*time.Millisecond, func() {
			select {
			case wake <- struct{}{}:
			default:
			}
		})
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
