// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"sync"
	"testing"
	"time"
)

func ptr(s string) *string { return &s }

// receiver records every request with the fake time it arrived at and answers what the test says.
type receiver struct {
	*httptest.Server
	mu    sync.Mutex
	reqs  []received
	reply func(r received) int
}

type received struct {
	At      time.Time
	EventID string
	Type    string
	Body    map[string]any
}

func newReceiver(t *testing.T, clock *fakeClock, reply func(received) int) *receiver {
	t.Helper()
	rc := &receiver{reply: reply}
	rc.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		got := received{At: clock.Now(), EventID: r.Header.Get("X-Dxos-Event-Id"), Type: r.Header.Get("Content-Type")}
		_ = json.Unmarshal(raw, &got.Body)
		rc.mu.Lock()
		rc.reqs = append(rc.reqs, got)
		rc.mu.Unlock()
		w.WriteHeader(rc.reply(got))
	}))
	t.Cleanup(rc.Close)
	return rc
}

func (rc *receiver) seen() []received {
	rc.mu.Lock()
	defer rc.mu.Unlock()
	return append([]received(nil), rc.reqs...)
}

func (rc *receiver) ids() []string {
	var out []string
	for _, r := range rc.seen() {
		out = append(out, r.EventID)
	}
	return out
}

func newDispatcher(store Store, clock *fakeClock, rc *receiver) (*Dispatcher, Subscription) {
	host := mustHost(rc.URL)
	d := NewDispatcher(store, clock, ParseAllowedHosts(host))
	return d, Subscription{Name: "sub", TopicPattern: "core.*", TargetURL: rc.URL + "/hook"}
}

func mustHost(raw string) string { u, _ := url.Parse(raw); return u.Hostname() }

// drive runs Step like the real loop and moves the fake clock by the wait it asks for, until done() or too many steps.
func drive(t *testing.T, d *Dispatcher, sub Subscription, clock *fakeClock, done func() bool) {
	t.Helper()
	for i := 0; i < 500; i++ {
		if done() {
			return
		}
		r := d.Step(context.Background(), sub)
		if !r.Progress && r.Wait > 0 {
			clock.Advance(r.Wait)
		}
	}
	t.Fatal("the dispatcher did not reach the expected state in 500 steps")
}

func TestPermanentErrorOfOneCooperativeDelaysAnotherByTwoShortRetries(t *testing.T) {
	clock, store := newFakeClock(), newMemStore()
	rc := newReceiver(t, clock, func(r received) int {
		if r.Body["htx_code"] == "TC" {
			return 422
		}
		return 200
	})
	d, sub := newDispatcher(store, clock, rc)
	store.Cursor(context.Background(), sub.Name)
	start := clock.Now()
	store.add(1, ptr("TC"), "core.proposal.created")
	store.add(2, ptr("LB"), "core.proposal.created")

	drive(t, d, sub, clock, func() bool { return store.cursor("sub").LastID == 2 })

	reqs := rc.seen()
	if len(reqs) != 4 { // the 422 event three times, then the other cooperative's event once
		t.Fatalf("requests = %d (%v), want 4", len(reqs), rc.ids())
	}
	if delay := reqs[3].At.Sub(start); delay != 4*time.Second {
		t.Fatalf("the event of LB arrived after %v, want exactly the two 2 s retries", delay)
	}
	if len(store.failures) != 1 {
		t.Fatalf("failures = %+v", store.failures)
	}
	f := store.failures[0]
	if f.EventID != 1 || f.Attempts != 3 || f.Class != Permanent || f.Status != 422 || f.Consumer != "sub" {
		t.Fatalf("failure = %+v", f)
	}
	if len(store.alerts) != 1 || store.alerts[0].HtxCode == nil || *store.alerts[0].HtxCode != "TC" {
		t.Fatalf("alerts = %+v", store.alerts)
	}
}

func TestTransientErrorBacksOffAndIsSkippedAfterTwelveAttempts(t *testing.T) {
	clock, store := newFakeClock(), newMemStore()
	rc := newReceiver(t, clock, func(r received) int {
		if r.EventID == "1" {
			return 503
		}
		return 200
	})
	d, sub := newDispatcher(store, clock, rc)
	store.Cursor(context.Background(), sub.Name)
	store.add(1, ptr("TC"), "core.proposal.created")
	store.add(2, ptr("TC"), "core.proposal.created")

	drive(t, d, sub, clock, func() bool { return store.cursor("sub").LastID == 2 })

	reqs := rc.seen()
	if len(reqs) != 13 {
		t.Fatalf("requests = %d, want 12 attempts and the next event", len(reqs))
	}
	want := []time.Duration{5, 10, 20, 40, 80, 160, 300, 300, 300, 300, 300}
	for i, w := range want {
		if got := reqs[i+1].At.Sub(reqs[i].At); got != w*time.Second {
			t.Errorf("gap before attempt %d = %v, want %v", i+2, got, w*time.Second)
		}
	}
	f := store.failures[0]
	if f.Attempts != 12 || f.Class != Transient || f.Status != 503 || f.EventID != 1 {
		t.Fatalf("failure = %+v", f)
	}
}

func TestRecoveryWithinTheAttemptsDeliversWithoutFailure(t *testing.T) {
	clock, store := newFakeClock(), newMemStore()
	calls := 0
	rc := newReceiver(t, clock, func(received) int {
		calls++
		if calls < 4 {
			return 429
		}
		return 204
	})
	d, sub := newDispatcher(store, clock, rc)
	store.Cursor(context.Background(), sub.Name)
	store.add(1, nil, "core.notification.created")
	drive(t, d, sub, clock, func() bool { return store.cursor("sub").LastID == 1 })
	if len(store.failures) != 0 || len(store.alerts) != 0 || store.cursor("sub").Attempts != 0 {
		t.Fatalf("failures %+v alerts %+v cursor %+v", store.failures, store.alerts, store.cursor("sub"))
	}
	if len(rc.seen()) != 4 {
		t.Fatalf("requests = %d, want 4", len(rc.seen()))
	}
}

func TestBodyAndHeaders(t *testing.T) {
	clock, store := newFakeClock(), newMemStore()
	rc := newReceiver(t, clock, func(received) int { return 200 })
	d, sub := newDispatcher(store, clock, rc)
	store.Cursor(context.Background(), sub.Name)
	store.add(7, ptr("TC"), "core.proposal.created")
	store.events[0].Subject = ptr("prop-1")
	drive(t, d, sub, clock, func() bool { return store.cursor("sub").LastID == 7 })
	got := rc.seen()[0]
	if got.EventID != "7" || got.Type != "application/json" {
		t.Fatalf("headers: %+v", got)
	}
	if got.Body["id"] != float64(7) || got.Body["htx_code"] != "TC" || got.Body["topic"] != "core.proposal.created" ||
		got.Body["subject"] != "prop-1" || got.Body["occurred_at"] != "2026-12-01T07:00:00Z" ||
		!reflect.DeepEqual(got.Body["payload"], map[string]any{"n": float64(1)}) || len(got.Body) != 6 {
		t.Fatalf("body = %v", got.Body)
	}
}

func TestTargetOutsideAllowListIsRefusedAndAlertedOnce(t *testing.T) {
	clock, store := newFakeClock(), newMemStore()
	hits := 0
	rc := newReceiver(t, clock, func(received) int { hits++; return 200 })
	d, _ := newDispatcher(store, clock, rc)
	sub := Subscription{Name: "evil", TopicPattern: "core.*", TargetURL: "http://example.org/steal"}
	store.Cursor(context.Background(), sub.Name)
	store.add(1, ptr("TC"), "core.proposal.created")
	for i := 0; i < 3; i++ {
		if r := d.Step(context.Background(), sub); r.Progress || r.Wait <= 0 {
			t.Fatalf("step %d = %+v", i, r)
		}
	}
	if hits != 0 {
		t.Fatal("a request went out")
	}
	if store.cursor("evil").LastID != 0 || len(store.failures) != 0 {
		t.Fatal("the cursor moved or a failure was recorded for a refused target")
	}
	if len(store.alerts) != 1 {
		t.Fatalf("alerts = %+v, want exactly one", store.alerts)
	}
}

func TestRedirectIsNotFollowedAndIsPermanent(t *testing.T) {
	clock, store := newFakeClock(), newMemStore()
	elsewhere := newReceiver(t, clock, func(received) int { return 200 })
	rc := newReceiver(t, clock, func(received) int { return 302 })
	rc.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rc.mu.Lock()
		rc.reqs = append(rc.reqs, received{At: clock.Now()})
		rc.mu.Unlock()
		http.Redirect(w, r, elsewhere.URL+"/landing", http.StatusFound)
	})
	d, sub := newDispatcher(store, clock, rc)
	store.Cursor(context.Background(), sub.Name)
	store.add(1, ptr("TC"), "core.proposal.created")
	drive(t, d, sub, clock, func() bool { return store.cursor("sub").LastID == 1 })
	if len(elsewhere.seen()) != 0 {
		t.Fatal("the redirect was followed")
	}
	f := store.failures[0]
	if f.Class != Permanent || f.Status != 302 || f.Attempts != 3 {
		t.Fatalf("failure = %+v", f)
	}
}

func TestNetworkErrorIsTransient(t *testing.T) {
	clock, store := newFakeClock(), newMemStore()
	rc := newReceiver(t, clock, func(received) int { return 200 })
	d, sub := newDispatcher(store, clock, rc)
	rc.Close() // nothing listens any more
	store.Cursor(context.Background(), sub.Name)
	store.add(1, ptr("TC"), "core.proposal.created")
	r := d.Step(context.Background(), sub)
	if r.Progress || r.Wait != 5*time.Second {
		t.Fatalf("step = %+v, want a 5 s back-off", r)
	}
	if c := store.cursor("sub"); c.Attempts != 1 || c.LastID != 0 || c.NextAttemptAt == nil {
		t.Fatalf("cursor = %+v", c)
	}
}

func TestTimeoutIsTransient(t *testing.T) {
	clock, store := newFakeClock(), newMemStore()
	rc := newReceiver(t, clock, func(received) int { return 200 })
	rc.Config.Handler = http.HandlerFunc(func(http.ResponseWriter, *http.Request) { time.Sleep(300 * time.Millisecond) })
	d, sub := newDispatcher(store, clock, rc)
	d.Client.Timeout = 50 * time.Millisecond
	store.Cursor(context.Background(), sub.Name)
	store.add(1, ptr("TC"), "core.proposal.created")
	r := d.Step(context.Background(), sub)
	if r.Progress || r.Wait != 5*time.Second || store.cursor("sub").Attempts != 1 {
		t.Fatalf("step = %+v cursor = %+v", r, store.cursor("sub"))
	}
}

func TestBackoffSurvivesARestart(t *testing.T) {
	clock, store := newFakeClock(), newMemStore()
	rc := newReceiver(t, clock, func(received) int { return 503 })
	d, sub := newDispatcher(store, clock, rc)
	store.Cursor(context.Background(), sub.Name)
	store.add(1, ptr("TC"), "core.proposal.created")
	d.Step(context.Background(), sub)
	// A new dispatcher (the service restarted) reads the same cursor and does not send before next_attempt_at.
	d2, _ := newDispatcher(store, clock, rc)
	clock.Advance(2 * time.Second)
	if r := d2.Step(context.Background(), sub); r.Progress || r.Wait != 3*time.Second {
		t.Fatalf("step = %+v, want a 3 s wait", r)
	}
	if len(rc.seen()) != 1 {
		t.Fatalf("requests = %d, want 1", len(rc.seen()))
	}
}

func TestOrderIsKeptAndOnlyMatchingTopicsAreSent(t *testing.T) {
	clock, store := newFakeClock(), newMemStore()
	rc := newReceiver(t, clock, func(received) int { return 200 })
	d, sub := newDispatcher(store, clock, rc)
	store.Cursor(context.Background(), sub.Name)
	topics := []string{"core.proposal.created", "tea.leaf_ticket.created", "core.proposal.decided", "core.notification.created", "tea.x.y"}
	for i, topic := range topics {
		store.add(int64(i+1), ptr("TC"), topic)
	}
	drive(t, d, sub, clock, func() bool { return store.cursor("sub").LastID == 4 })
	if got := rc.ids(); !reflect.DeepEqual(got, []string{"1", "3", "4"}) {
		t.Fatalf("delivered %v", got)
	}
}

func TestCrashBetweenSendAndCursorUpdateSendsAgain(t *testing.T) {
	clock, store := newFakeClock(), newMemStore()
	rc := newReceiver(t, clock, func(received) int { return 200 })
	d, sub := newDispatcher(store, clock, rc)
	store.Cursor(context.Background(), sub.Name)
	store.add(1, ptr("TC"), "core.proposal.created")
	store.failAdvance = 1
	drive(t, d, sub, clock, func() bool { return store.cursor("sub").LastID == 1 })
	if got := rc.ids(); !reflect.DeepEqual(got, []string{"1", "1"}) {
		t.Fatalf("delivered %v, want the same id twice (at least once)", got)
	}
}

func TestNewSubscriptionStartsAfterTheNewestEvent(t *testing.T) {
	clock, store := newFakeClock(), newMemStore()
	rc := newReceiver(t, clock, func(received) int { return 200 })
	d, sub := newDispatcher(store, clock, rc)
	store.add(1, ptr("TC"), "core.proposal.created") // older than the subscription
	if r := d.Step(context.Background(), sub); r.Progress {
		t.Fatal("the history was replayed")
	}
	store.add(2, ptr("TC"), "core.proposal.created")
	drive(t, d, sub, clock, func() bool { return store.cursor("sub").LastID == 2 })
	if got := rc.ids(); !reflect.DeepEqual(got, []string{"2"}) {
		t.Fatalf("delivered %v", got)
	}
}

func TestRetryDelayCountsFromTheEndOfTheAttempt(t *testing.T) {
	clock, store := newFakeClock(), newMemStore()
	var starts []time.Time
	rc := newReceiver(t, clock, func(r received) int {
		starts = append(starts, r.At)
		clock.Advance(10 * time.Second) // the request ran into the 10 s timeout
		return 503
	})
	d, sub := newDispatcher(store, clock, rc)
	store.Cursor(context.Background(), sub.Name)
	store.add(1, ptr("TC"), "core.proposal.created")
	drive(t, d, sub, clock, func() bool { return len(starts) == 4 })
	// start to start: the 10 s the attempt took, plus the pause of 5, 10 and 20 s.
	for i, want := range []time.Duration{15, 20, 30} {
		if got := starts[i+1].Sub(starts[i]); got != want*time.Second {
			t.Errorf("attempt %d to %d: %v, want %v", i+1, i+2, got, want*time.Second)
		}
	}
}

func TestAFailureThatCannotBeRecordedBacksOffInsteadOfSpinning(t *testing.T) {
	clock, store := newFakeClock(), newMemStore()
	rc := newReceiver(t, clock, func(received) int { return 422 })
	d, sub := newDispatcher(store, clock, rc)
	store.Cursor(context.Background(), sub.Name)
	store.add(1, ptr("TC"), "core.proposal.created")
	store.failFail = 1
	for i := 0; i < 2; i++ {
		if r := d.Step(context.Background(), sub); r.Wait != 2*time.Second {
			t.Fatalf("step %d = %+v", i, r)
		}
		clock.Advance(2 * time.Second)
	}
	// The third attempt gives up, the failure insert is refused: the attempt is recorded with the permanent pause.
	r := d.Step(context.Background(), sub)
	if r.Progress || r.Wait != 2*time.Second || store.cursor("sub").NextAttemptAt == nil || store.cursor("sub").Attempts != 3 {
		t.Fatalf("step = %+v cursor = %+v: want a recorded attempt and the permanent pause", r, store.cursor("sub"))
	}
	clock.Advance(2 * time.Second)
	if r := d.Step(context.Background(), sub); !r.Progress || len(store.failures) != 1 {
		t.Fatalf("the failure was not recorded once the store worked: %+v %+v", r, store.failures)
	}
}

// A subscription found in the list starts its own loop, a removed one stops, a changed one restarts with the new target.
func TestRunStartsStopsAndRestartsSubscriptions(t *testing.T) {
	store := newMemStore()
	clock := newFakeClock()
	first := newReceiver(t, clock, func(received) int { return 200 })
	second := newReceiver(t, clock, func(received) int { return 200 })
	d := NewDispatcher(store, realClock{}, ParseAllowedHosts("127.0.0.1"))
	d.Poll = 20 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { d.Run(ctx, nil, nil); close(done) }()
	defer func() { cancel(); <-done }()

	waitFor := func(what string, cond func() bool) {
		t.Helper()
		for i := 0; i < 300; i++ {
			if cond() {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("timed out: %s", what)
	}
	sub := Subscription{Name: "sub", TopicPattern: "core.*", TargetURL: first.URL + "/hook"}
	store.setSubs(sub)
	waitFor("the cursor of the new subscription", func() bool { _, ok := store.cursorOK("sub"); return ok })
	store.add(1, ptr("TC"), "core.proposal.created")
	waitFor("a new subscription delivers", func() bool { return len(first.seen()) == 1 })

	sub.TargetURL = second.URL + "/hook"
	store.setSubs(sub)
	time.Sleep(100 * time.Millisecond)
	store.add(2, ptr("TC"), "core.proposal.created")
	waitFor("a changed subscription restarts with the new target", func() bool { return len(second.seen()) == 1 })
	if len(first.seen()) != 1 {
		t.Fatalf("the old target got %d requests", len(first.seen()))
	}

	store.setSubs()
	time.Sleep(150 * time.Millisecond)
	store.add(3, ptr("TC"), "core.proposal.created")
	time.Sleep(250 * time.Millisecond)
	if len(second.seen()) != 1 {
		t.Fatalf("a removed subscription still delivers: %d", len(second.seen()))
	}
}

type headerCatcher struct{ got http.Header }

func (c *headerCatcher) RoundTrip(r *http.Request) (*http.Response, error) {
	c.got = r.Header.Clone()
	return &http.Response{StatusCode: 204, Body: http.NoBody, Request: r}, nil
}

func TestSendOutboxSecretOnlyToWeb(t *testing.T) {
	cases := []struct {
		name, url, secret, want string
	}{
		{"web gets it", "http://web:3000/api/internal/x", "s3cret", "s3cret"},
		{"n8n never", "http://n8n:5678/webhook/x", "s3cret", ""},
		{"lookalike host never", "http://web.evil:3000/x", "s3cret", ""},
		{"empty secret sends nothing", "http://web:3000/x", "", ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			catcher := &headerCatcher{}
			d := NewDispatcher(nil, realClock{}, ParseAllowedHosts("n8n,web"))
			d.Client = &http.Client{Transport: catcher}
			d.Secret = c.secret
			if _, err := d.send(context.Background(), Subscription{TargetURL: c.url}, Event{ID: 1}); err != nil {
				t.Fatal(err)
			}
			vals := catcher.got.Values("X-Dxos-Outbox-Secret")
			if c.want == "" && len(vals) != 0 || c.want != "" && (len(vals) != 1 || vals[0] != c.want) {
				t.Fatalf("header = %v, want %q", vals, c.want)
			}
		})
	}
}
