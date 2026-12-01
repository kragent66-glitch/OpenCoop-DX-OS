// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// dragon-fruit is the plugin of a dragon fruit cooperative that exports: orchards and their pillars, overlapping
// flowering cycles, night lighting, export markets, growing-area codes (PUC) and packing facility codes (PHC). It talks
// to the core only through the plugin contract (docs/miniapps.md, section 10) and keeps its data in schema app_dragon_fruit.
package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

const (
	listenAddr = ":8080"
	dbSchema   = "app_dragon_fruit" // the schema ./dxos creates for the app id
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		log.Print(err)
		os.Exit(1)
	}
}

// run picks the command: no argument serves, "healthcheck" is the Docker check, "seed-demo <HTX>" fills the demo data.
func run(args []string) error {
	switch {
	case len(args) == 1 && args[0] == "healthcheck":
		return healthcheck()
	case len(args) == 2 && args[0] == "seed-demo":
		return runSeed(args[1])
	case len(args) == 0:
		return serve()
	default:
		return errors.New(usage)
	}
}

const usage = "usage: dragon-fruit [healthcheck | seed-demo <HTX>]"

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
	core := NewCoreClient(os.Getenv("DXOS_CORE_INTERNAL_URL"), secret)
	base, err := parsePublicBase(os.Getenv("DXOS_PUBLIC_BASE_URL"))
	if err != nil {
		log.Printf("DXOS_PUBLIC_BASE_URL ignored (%v): the trace page draws no QR code", err)
		base = ""
	}
	app := NewServer(store, core, Config{Secret: secret, PublicBaseURL: base})
	server := &http.Server{Addr: listenAddr, Handler: app.Handler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 60 * time.Second,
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

// parsePublicBase accepts the empty string (no QR code) or an absolute http or https origin: a host, no user, path,
// query or fragment. It returns the origin without a trailing slash.
func parsePublicBase(raw string) (string, error) {
	if raw == "" {
		return "", nil
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil ||
		(u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" || strings.ContainsAny(raw, " \t\r\n") {
		return "", errors.New("it must be an absolute http or https origin such as https://opentea.example.com")
	}
	return u.Scheme + "://" + u.Host, nil
}

// runSeed is `dragon-fruit seed-demo <HTX>`: it fills the plugin's own tables for the demo and registers the cold room
// in the core in app mode. It prints one summary line. The image has no shell, so it runs as an exec-form argv.
func runSeed(htx string) error {
	ctx := context.Background()
	store, err := NewPgStore(ctx, os.Getenv("DXOS_APP_DB_URL"), dbSchema)
	if err != nil {
		return err
	}
	defer store.Close()
	core := NewCoreClient(os.Getenv("DXOS_CORE_INTERNAL_URL"), os.Getenv("DXOS_APP_GATEWAY_SECRET"))
	summary, err := seedDemo(ctx, store, core, htx, time.Now())
	if err != nil {
		return err
	}
	fmt.Println(summary)
	return nil
}
