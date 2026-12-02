// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"strconv"
	"sync"
	"time"
)

// Clock lets the tests move time by hand.
type Clock interface {
	Now() time.Time
	After(d time.Duration) <-chan time.Time
}

type realClock struct{}

func (realClock) Now() time.Time                         { return time.Now() }
func (realClock) After(d time.Duration) <-chan time.Time { return time.After(d) }

// Dispatcher pushes the events of core.outbox to the targets of the subscriptions, in id order per subscription, at
// least once: the cursor moves only after a 2xx or after a failure was recorded. The retry rule is in classify.go.
// Wake-ups come from LISTEN core_outbox. NOTIFY serialises the commits of the transactions that notified; at the
// volume of a cooperative platform that costs nothing, and the 5 s poll covers a missed notification.
type Dispatcher struct {
	Store   Store
	Client  *http.Client
	Clock   Clock
	Allowed map[string]bool
	Secret  string // DXOS_OUTBOX_SECRET: proves to the web that a delivery came from the outbox; never sent elsewhere
	Poll    time.Duration

	mu      sync.Mutex
	refused map[string]bool // subscriptions already alerted, by name and URL
}

func NewDispatcher(store Store, clock Clock, allowed map[string]bool) *Dispatcher {
	return &Dispatcher{
		Store: store, Clock: clock, Allowed: allowed, Poll: 5 * time.Second, refused: map[string]bool{},
		Client: &http.Client{
			Timeout:       10 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
			Transport:     &http.Transport{Proxy: nil, DisableKeepAlives: true},
		},
	}
}

// StepResult tells the loop what to do next: go again at once, or wait.
type StepResult struct {
	Progress bool
	Wait     time.Duration
}

// Step handles at most one event of one subscription.
func (d *Dispatcher) Step(ctx context.Context, sub Subscription) StepResult {
	idle := StepResult{Wait: d.Poll}
	if err := CheckTarget(sub.TargetURL, d.Allowed); err != nil {
		d.refuse(ctx, sub, err)
		return idle
	}
	cur, err := d.Store.Cursor(ctx, sub.Name)
	if err != nil {
		log.Printf("subscription %s: cursor: %v", sub.Name, err)
		return idle
	}
	if now := d.Clock.Now(); cur.NextAttemptAt != nil && now.Before(*cur.NextAttemptAt) {
		return StepResult{Wait: cur.NextAttemptAt.Sub(now)}
	}
	ev, found, err := d.Store.NextEvent(ctx, cur, sub.TopicPattern)
	if err != nil {
		log.Printf("subscription %s: read events: %v", sub.Name, err)
		return idle
	}
	if !found {
		return idle
	}
	status, sendErr := d.send(ctx, sub, ev)
	class := Classify(status, sendErr)
	if class == Delivered {
		if err := d.Store.Advance(ctx, sub.Name, ev); err != nil {
			// The receiver has the event but the cursor did not move: the next step sends it again (at least once).
			log.Printf("subscription %s: advance after event %d: %v", sub.Name, ev.ID, err)
			return StepResult{Wait: time.Second}
		}
		return StepResult{Progress: true}
	}
	lastErr := describe(status, sendErr)
	attempts := cur.Attempts + 1
	// The wait is counted from the end of the attempt: a send that ran into the 10 s timeout must not eat the pause.
	finished := d.Clock.Now()
	if attempts >= MaxAttempts(class) {
		if err := d.Store.Fail(ctx, sub.Name, ev, attempts, class, status, lastErr); err != nil {
			// Recording the failure failed (a refused insert, a permission): back off like any failed attempt, not every second.
			log.Printf("subscription %s: record failure of event %d: %v", sub.Name, ev.ID, err)
			delay := RetryDelay(class, attempts)
			if err := d.Store.RecordAttempt(ctx, sub.Name, attempts, finished.Add(delay), lastErr); err != nil {
				log.Printf("subscription %s: record attempt of event %d: %v", sub.Name, ev.ID, err)
			}
			return StepResult{Wait: delay}
		}
		log.Printf("subscription %s: gave up on event %d after %d attempts (%s, %s)", sub.Name, ev.ID, attempts, class, lastErr)
		return StepResult{Progress: true}
	}
	delay := RetryDelay(class, attempts)
	if err := d.Store.RecordAttempt(ctx, sub.Name, attempts, finished.Add(delay), lastErr); err != nil {
		log.Printf("subscription %s: record attempt of event %d: %v", sub.Name, ev.ID, err)
	}
	return StepResult{Wait: delay}
}

func describe(status int, err error) string {
	if err != nil {
		return truncate(err.Error(), 300)
	}
	return "HTTP " + strconv.Itoa(status)
}

// refuse alerts once per subscription and URL; nothing is sent and the cursor stays where it is.
func (d *Dispatcher) refuse(ctx context.Context, sub Subscription, why error) {
	key := sub.Name + "|" + sub.TargetURL
	d.mu.Lock()
	done := d.refused[key]
	d.mu.Unlock()
	if done {
		return
	}
	title := "Đăng ký sự kiện bị từ chối: " + sub.Name
	// No cooperative, so the alert is only recorded; the text names the subscription, not its URL.
	if err := d.Store.Alert(ctx, nil, title, "Địa chỉ đích của đăng ký không nằm trong danh sách cho phép; không gửi gì."); err != nil {
		log.Printf("subscription %s refused (%v), alert failed: %v", sub.Name, why, err)
		return
	}
	d.mu.Lock()
	d.refused[key] = true
	d.mu.Unlock()
	log.Printf("subscription %s refused: %v", sub.Name, why)
}

// send posts one event; the target was checked by the caller. A transport error is returned as err, a response as status.
func (d *Dispatcher) send(ctx context.Context, sub Subscription, ev Event) (int, error) {
	payload := ev.Payload
	if len(payload) == 0 {
		payload = json.RawMessage(`{}`)
	}
	body, err := json.Marshal(struct {
		ID         int64           `json:"id"`
		OccurredAt string          `json:"occurred_at"`
		HtxCode    *string         `json:"htx_code"`
		Topic      string          `json:"topic"`
		Subject    *string         `json:"subject"`
		Payload    json.RawMessage `json:"payload"`
	}{ev.ID, ev.OccurredAt.UTC().Format(time.RFC3339Nano), ev.HtxCode, ev.Topic, ev.Subject, payload})
	if err != nil {
		return 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, sub.TargetURL, bytes.NewReader(body))
	if err != nil {
		return 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Dxos-Event-Id", strconv.FormatInt(ev.ID, 10))
	if d.Secret != "" && req.URL.Hostname() == "web" {
		req.Header.Set("X-Dxos-Outbox-Secret", d.Secret)
	}
	resp, err := d.Client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	return resp.StatusCode, nil
}

// Run keeps one goroutine per enabled subscription (started, restarted when its target or pattern changed, stopped when
// removed or disabled), reloading the list every poll, until ctx ends. wake carries the LISTEN notifications.
func (d *Dispatcher) Run(ctx context.Context, wake <-chan struct{}, onTick func()) {
	type running struct {
		sub    Subscription
		cancel context.CancelFunc
		wake   chan struct{}
	}
	loops := map[string]*running{}
	var wg sync.WaitGroup
	defer wg.Wait()
	for {
		if onTick != nil {
			onTick()
		}
		if subs, err := d.Store.Subscriptions(ctx); err != nil {
			log.Printf("load subscriptions: %v", err)
		} else {
			seen := map[string]bool{}
			for _, sub := range subs {
				seen[sub.Name] = true
				if r := loops[sub.Name]; r != nil && r.sub == sub {
					continue
				} else if r != nil {
					r.cancel()
				}
				loopCtx, cancel := context.WithCancel(ctx)
				r := &running{sub: sub, cancel: cancel, wake: make(chan struct{}, 1)}
				loops[sub.Name] = r
				wg.Add(1)
				go func() { defer wg.Done(); d.loop(loopCtx, sub, r.wake) }()
			}
			for name, r := range loops {
				if !seen[name] {
					r.cancel()
					delete(loops, name)
				}
			}
		}
		select {
		case <-ctx.Done():
			for _, r := range loops {
				r.cancel()
			}
			return
		case <-wake:
			for _, r := range loops {
				select {
				case r.wake <- struct{}{}:
				default:
				}
			}
		case <-d.Clock.After(d.Poll):
		}
	}
}

func (d *Dispatcher) loop(ctx context.Context, sub Subscription, wake <-chan struct{}) {
	for ctx.Err() == nil {
		r := d.Step(ctx, sub)
		if r.Progress {
			continue
		}
		wait := min(max(r.Wait, 100*time.Millisecond), d.Poll)
		select {
		case <-ctx.Done():
			return
		case <-wake:
		case <-d.Clock.After(wait):
		}
	}
}
