// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"path/filepath"
	"sync"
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

type fakeListener struct {
	notifications int // answered before the connection breaks; -1 stays up
}

func (l *fakeListener) WaitForNotification(ctx context.Context) error {
	if l.notifications > 0 {
		l.notifications--
		return nil
	}
	if l.notifications == 0 {
		return errors.New("connection lost")
	}
	<-ctx.Done()
	return ctx.Err()
}
func (l *fakeListener) Close() {}

func TestListenReconnectsAfterAFailedDialAndALostConnection(t *testing.T) {
	var mu sync.Mutex
	dials := 0
	dial := func(context.Context) (listener, error) {
		mu.Lock()
		defer mu.Unlock()
		dials++
		switch dials {
		case 1:
			return nil, errors.New("database starting")
		case 2:
			return &fakeListener{notifications: 1}, nil // one wake-up, then the connection breaks
		default:
			return &fakeListener{notifications: -1}, nil // stays up
		}
	}
	wake := make(chan struct{}, 4)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { listen(ctx, dial, 5*time.Millisecond, wake); close(done) }()
	select {
	case <-wake:
	case <-time.After(2 * time.Second):
		t.Fatal("no wake-up after the reconnect")
	}
	for i := 0; i < 200; i++ {
		mu.Lock()
		n := dials
		mu.Unlock()
		if n >= 3 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	<-done
	mu.Lock()
	defer mu.Unlock()
	if dials < 3 {
		t.Fatalf("dials = %d, want a third one after the connection broke", dials)
	}
}
