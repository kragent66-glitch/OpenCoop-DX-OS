// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"errors"
	"net/url"
	"strings"
	"time"
)

// ErrorClass is what a delivery attempt turned out to be.
type ErrorClass int

const (
	Delivered ErrorClass = iota // 2xx
	Transient                   // the receiver may recover: network error, timeout, 5xx, 408, 429
	Permanent                   // the receiver said no: every other status (4xx, and a 3xx because redirects are not followed)
)

func (c ErrorClass) String() string {
	switch c {
	case Delivered:
		return "delivered"
	case Transient:
		return "transient"
	default:
		return "permanent"
	}
}

// Classify turns the outcome of one POST into a class. A transport error wins over any status.
func Classify(statusCode int, err error) ErrorClass {
	switch {
	case err != nil:
		return Transient
	case statusCode >= 200 && statusCode < 300:
		return Delivered
	case statusCode >= 500 || statusCode == 408 || statusCode == 429:
		return Transient
	default:
		return Permanent
	}
}

// The owner's rule (spec 4.4). Transient: back off 5 s doubling to 5 min, at most 12 attempts. Permanent: at most two
// retries, 2 s apart (three attempts).
const (
	transientAttempts = 12
	permanentAttempts = 3
	transientBase     = 5 * time.Second
	transientCap      = 5 * time.Minute
	permanentDelay    = 2 * time.Second
)

// MaxAttempts is the number of attempts of one event, the first one included, before it is given up on.
func MaxAttempts(c ErrorClass) int {
	if c == Transient {
		return transientAttempts
	}
	return permanentAttempts
}

// RetryDelay is the wait after the given failed attempt (1 is the first attempt).
func RetryDelay(c ErrorClass, attempt int) time.Duration {
	if c != Transient {
		return permanentDelay
	}
	d := transientBase
	for i := 1; i < attempt && d < transientCap; i++ {
		d *= 2
	}
	return min(d, transientCap)
}

// MatchTopic: a pattern is an exact topic, or a prefix ending in '*'.
func MatchTopic(pattern, topic string) bool {
	if prefix, ok := strings.CutSuffix(pattern, "*"); ok {
		return strings.HasPrefix(topic, prefix)
	}
	return pattern == topic
}

// ParseAllowedHosts reads DXOS_OUTBOX_ALLOWED_HOSTS (operator-only); empty means the spec's list: n8n and web.
func ParseAllowedHosts(raw string) map[string]bool {
	hosts := map[string]bool{}
	for _, h := range strings.Split(raw, ",") {
		if h = strings.ToLower(strings.TrimSpace(h)); h != "" {
			hosts[h] = true
		}
	}
	if len(hosts) == 0 {
		return map[string]bool{"n8n": true, "web": true}
	}
	return hosts
}

// CheckTarget accepts only http://<allowed host>[:port]/... without credentials. It runs when a subscription is
// written and again before every send, so a row written by hand cannot make the service call anything else.
func CheckTarget(raw string, allowed map[string]bool) error {
	u, err := url.Parse(raw)
	if err != nil {
		return errors.New("target is not a valid URL")
	}
	if u.Scheme != "http" {
		return errors.New("target must use http on the internal network")
	}
	if u.User != nil {
		return errors.New("target must not carry credentials")
	}
	if host := strings.ToLower(u.Hostname()); !allowed[host] {
		return errors.New("target host " + host + " is not on the allow-list")
	}
	return nil
}
