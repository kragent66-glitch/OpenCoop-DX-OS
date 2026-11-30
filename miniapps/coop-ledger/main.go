// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// coop-ledger is a horizontal plugin every cooperative can install: the cooperative's ledger split into internal and
// external transactions, the season settlement of each member, and the yearly distribution of income by use of
// services under article 86 of the Law on Cooperatives 2023 (spec 2026-11-30, PR 6, Q8 and Q9). It talks to the core
// only through the plugin contract (docs/miniapps.md, section 10).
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
	_ "time/tzdata"
)

const (
	listenAddr = ":8080"
	dbSchema   = "app_coop_ledger" // the schema ./dxos creates for the app id
)

func main() {
	args := os.Args[1:]
	var err error
	switch {
	case len(args) == 1 && args[0] == "healthcheck":
		err = healthcheck()
	case len(args) == 0:
		err = serve()
	default:
		err = errors.New("usage: coop-ledger [healthcheck]")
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
