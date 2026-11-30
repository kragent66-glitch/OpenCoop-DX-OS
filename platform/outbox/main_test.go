// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"path/filepath"
	"testing"
	"time"
)

func TestHealthcheck(t *testing.T) {
	path := filepath.Join(t.TempDir(), "beat")
	if healthcheck(path, time.Now()) != 1 {
		t.Fatal("no heartbeat file must be unhealthy")
	}
	touch(path)
	if healthcheck(path, time.Now()) != 0 {
		t.Fatal("a fresh heartbeat must be healthy")
	}
	if healthcheck(path, time.Now().Add(2*time.Minute)) != 1 {
		t.Fatal("a stale heartbeat must be unhealthy")
	}
}

func TestSplitPattern(t *testing.T) {
	if v, p := splitPattern("app.shrimp.*"); v != "app.shrimp." || !p {
		t.Fatalf("%q %v", v, p)
	}
	if v, p := splitPattern("core.notification.created"); v != "core.notification.created" || p {
		t.Fatalf("%q %v", v, p)
	}
}
