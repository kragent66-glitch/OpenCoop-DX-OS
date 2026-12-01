// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// shrimp-farm is the pond-management plugin for a shrimp cooperative: ponds registered as core assets, a feeding log,
// harvest lots, a public trace page and an agent worker. It talks to the core only through the plugin contract
// (docs/miniapps.md, section 10).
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
	dbSchema   = "app_shrimp_farm" // the schema ./dxos creates for the app id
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
		err = errors.New("usage: shrimp-farm [healthcheck | seed-demo <HTX>]")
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
	core := NewCoreClient(os.Getenv("DXOS_CORE_INTERNAL_URL"), secret)
	base, err := parsePublicBase(os.Getenv("DXOS_PUBLIC_BASE_URL"))
	if err != nil {
		log.Printf("DXOS_PUBLIC_BASE_URL ignored (%v): the trace page draws no QR code", err)
		base = ""
	}
	app := NewServer(store, core, Config{Secret: secret, PublicBaseURL: base})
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

// runSeed is `shrimp-farm seed-demo <HTX>`: it fills the plugin's own tables for the demo and registers the ponds in
// the core in app mode. It prints one summary line.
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

// demoCanals feed the demo ponds: A1 and A2 share K1, so their stocking plans must take water on different days.
var demoCanals = []CanalRoute{
	{Code: "K1", Name: "Kênh Ba Gò", TideZone: "Triều cường giữa tháng", IntakeStatus: IntakeOpen},
	{Code: "K2", Name: "Kênh Cây Dừa", TideZone: "Triều cường giữa tháng", IntakeStatus: IntakeAdvisory},
}

// demoHatcheries: one approved, one waiting for the manager. No certificate is seeded: its file would have to go
// through the core's scanner, which is the point of the Seed Gate.
var demoHatcheries = []Hatchery{
	{Code: "BL01", Name: "Trại giống Bạc Liêu", Address: "Phường 8, TP Bạc Liêu", LicenseNo: "SXG-BL-2026-014", Approved: true},
	{Code: "CM02", Name: "Trại giống Cà Mau", Address: "Xã Tân Thành, TP Cà Mau"},
}

// demoDrugs are sample entries, marked as such: the real catalogue and its withdrawal days come from the fisheries office.
var demoDrugs = []Drug{
	{Code: "MAU-A", Name: "Thuốc mẫu A (Mẫu)", ActiveIngredient: "Hoạt chất mẫu", WithdrawalDays: 7, Approved: true},
	{Code: "MAU-B", Name: "Thuốc mẫu B (Mẫu)", ActiveIngredient: "Hoạt chất mẫu", WithdrawalDays: 14},
}

var demoPonds = []Pond{
	{Code: "A1", Name: "Ao nuôi 1", AreaM2: 1200, CanalCode: "K1", FarmingMode: ModeIntensive},
	{Code: "A2", Name: "Ao nuôi 2", AreaM2: 1500, CanalCode: "K1", FarmingMode: ModeIntensive},
	{Code: "B1", Name: "Ao ương B1", AreaM2: 800, CanalCode: "K2", FarmingMode: ModeExtensive},
}

const demoFeedingDays = 14

// seedDemo saves two canal routes, registers three ponds on them in the core (app mode) and saves them, then, only when the cooperative has no
// feedings or harvests yet, adds 14 days of feedings for each pond and two harvest lots (each recorded in the audit
// chain). A second run changes nothing. The sensor readings are not published here: that is the demo's MQTT step.
func seedDemo(ctx context.Context, store Store, core Core, htx string, now time.Time) (string, error) {
	if !htxPattern.MatchString(htx) {
		return "", errors.New("the cooperative code is 1 to 20 characters: capital letters, digits, - or _")
	}
	who := Caller{Htx: htx}
	for _, canal := range demoCanals {
		if err := store.SaveCanal(ctx, htx, canal); err != nil {
			return "", fmt.Errorf("save canal %s: %w", canal.Code, err)
		}
	}
	for _, h := range demoHatcheries {
		if err := store.SaveHatchery(ctx, htx, h); err != nil {
			return "", fmt.Errorf("save hatchery %s: %w", h.Code, err)
		}
	}
	for _, d := range demoDrugs {
		if err := store.SaveDrug(ctx, htx, d); err != nil {
			return "", fmt.Errorf("save drug %s: %w", d.Code, err)
		}
	}
	for _, pond := range demoPonds {
		if err := core.RegisterPond(ctx, who, pond.Code, pond.Name, pond.AreaM2); err != nil {
			return "", fmt.Errorf("register pond %s: %w", pond.Code, err)
		}
		if err := store.SavePond(ctx, htx, pond); err != nil {
			return "", fmt.Errorf("save pond %s: %w", pond.Code, err)
		}
	}
	has, err := store.HasData(ctx, htx)
	if err != nil {
		return "", err
	}
	if has {
		return fmt.Sprintf("seed-demo %s: ponds=%d, feedings and harvests already there, nothing added", htx, len(demoPonds)), nil
	}
	today := vietnamDay(now)
	feedings := 0
	for p, pond := range demoPonds {
		for back := demoFeedingDays - 1; back >= 0; back-- {
			fedOn := today.AddDate(0, 0, -back)
			line := Feeding{PondCode: pond.Code, FedOn: fedOn, Feed: "Cám 3 mm", AmountKg: float64(8 + (p*3+back)%5),
				RecordedBySub: "seed-demo", RecordedByName: "Dữ liệu mẫu", CreatedAt: time.Date(fedOn.Year(), fedOn.Month(), fedOn.Day(), 7, 0, 0, 0, vietnam)}
			if err := store.AddFeeding(ctx, htx, line); err != nil {
				return "", fmt.Errorf("add feeding: %w", err)
			}
			feedings++
		}
	}
	lots := []Harvest{
		{PondCode: "A1", HarvestedOn: today.AddDate(0, 0, -3), WeightKg: 520, SizePerKg: 55},
		{PondCode: "A2", HarvestedOn: today.AddDate(0, 0, -8), WeightKg: 610, SizePerKg: 60},
	}
	for _, lot := range lots {
		if _, err := recordHarvest(ctx, store, core, who, htx, lot); err != nil {
			return "", fmt.Errorf("record harvest of %s: %w", lot.PondCode, err)
		}
	}
	return fmt.Sprintf("seed-demo %s: ponds=%d feedings=%d harvests=%d", htx, len(demoPonds), feedings, len(lots)), nil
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
