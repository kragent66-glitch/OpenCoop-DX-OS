// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// lychee-orchard is the plugin of a lychee cooperative that exports: orchard blocks, a spray log, the pre-harvest interval
// (PHI) gate on harvest lots, and export batches. It talks to the core only through the plugin contract
// (docs/miniapps.md, section 10).
package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

const (
	listenAddr = ":8080"
	dbSchema   = "app_lychee_orchard" // the schema ./dxos creates for the app id
)

func main() {
	args := os.Args[1:]
	var err error
	switch {
	case len(args) == 1 && args[0] == "healthcheck":
		err = healthcheck()
	case len(args) == 2 && args[0] == "seed-demo":
		err = runSeed(args[1])
	case len(args) == 0:
		err = serve()
	default:
		err = errors.New("usage: lychee-orchard [healthcheck | seed-demo <HTX>]")
	}
	if err != nil {
		log.Print(err)
		os.Exit(1)
	}
}

// healthcheck is the Docker health check: the image has no shell, so the binary asks its own /healthz.
func healthcheck() error {
	client := &http.Client{Timeout: 3 * time.Second}
	res, err := client.Get("http://127.0.0.1" + listenAddr + "/healthz")
	if err != nil {
		return errors.New("health check: no answer")
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return fmt.Errorf("health check: status %d", res.StatusCode)
	}
	return nil
}

func serve() error {
	secret := os.Getenv("DXOS_APP_GATEWAY_SECRET")
	if secret == "" {
		log.Print("DXOS_APP_GATEWAY_SECRET is not set: refusing every request except /healthz")
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	store, err := NewPgStore(ctx, os.Getenv("DXOS_APP_DB_URL"), dbSchema)
	if err != nil {
		return err
	}
	defer store.Close()
	app := NewServer(store, NewCoreClient(os.Getenv("DXOS_CORE_INTERNAL_URL"), secret), Config{Secret: secret})
	server := &http.Server{Addr: listenAddr, Handler: app.Handler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second,
		WriteTimeout: 60 * time.Second, IdleTimeout: 60 * time.Second}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdown)
	}()
	if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// runSeed is `lychee-orchard seed-demo <HTX>`: it fills the plugin's own tables for the demo, only when the cooperative has no
// block yet, and prints one summary line.
func runSeed(htx string) error {
	if err := checkSeedHtx(htx); err != nil {
		return err
	}
	ctx := context.Background()
	store, err := NewPgStore(ctx, os.Getenv("DXOS_APP_DB_URL"), dbSchema)
	if err != nil {
		return err
	}
	defer store.Close()
	counts, err := store.Seed(ctx, htx, vnDay(time.Now()))
	if err != nil {
		return fmt.Errorf("seed-demo: %w", err)
	}
	fmt.Println(counts.Line(htx))
	return nil
}

// demoHtx is the only cooperative the demo data fits: its households are hh_ln_1..3 and its farmer account is farmer_ln.
const demoHtx = "LN"

func checkSeedHtx(htx string) error {
	if htx != demoHtx {
		return fmt.Errorf("seed-demo supports only the demo cooperative %s, not %q", demoHtx, htx)
	}
	return nil
}
