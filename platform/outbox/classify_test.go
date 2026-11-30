// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestClassify(t *testing.T) {
	cases := []struct {
		status int
		err    error
		want   ErrorClass
	}{
		{200, nil, Delivered}, {201, nil, Delivered}, {204, nil, Delivered}, {299, nil, Delivered},
		{0, errors.New("connection refused"), Transient},
		{0, context.DeadlineExceeded, Transient},
		{500, nil, Transient}, {502, nil, Transient}, {503, nil, Transient}, {504, nil, Transient}, {599, nil, Transient},
		{408, nil, Transient}, {429, nil, Transient},
		{400, nil, Permanent}, {401, nil, Permanent}, {403, nil, Permanent}, {404, nil, Permanent}, {410, nil, Permanent},
		{422, nil, Permanent}, {499, nil, Permanent},
		{301, nil, Permanent}, {302, nil, Permanent}, {307, nil, Permanent}, // a redirect is never followed
		{100, nil, Permanent},
	}
	for _, c := range cases {
		if got := Classify(c.status, c.err); got != c.want {
			t.Errorf("Classify(%d, %v) = %v, want %v", c.status, c.err, got, c.want)
		}
	}
	// An error wins over a status code.
	if got := Classify(200, errors.New("reset")); got != Transient {
		t.Errorf("error with 200 = %v, want Transient", got)
	}
}

func TestPolicyTransient(t *testing.T) {
	if MaxAttempts(Transient) != 12 {
		t.Fatalf("transient max attempts = %d, want 12", MaxAttempts(Transient))
	}
	want := []time.Duration{5, 10, 20, 40, 80, 160, 300, 300, 300, 300, 300}
	for i, w := range want {
		if got := RetryDelay(Transient, i+1); got != w*time.Second {
			t.Errorf("delay after attempt %d = %v, want %v", i+1, got, w*time.Second)
		}
	}
}

func TestPolicyPermanent(t *testing.T) {
	// At most two retries: three attempts in all, two seconds apart.
	if MaxAttempts(Permanent) != 3 {
		t.Fatalf("permanent max attempts = %d, want 3", MaxAttempts(Permanent))
	}
	for attempt := 1; attempt <= 2; attempt++ {
		if got := RetryDelay(Permanent, attempt); got != 2*time.Second {
			t.Errorf("delay after attempt %d = %v, want 2s", attempt, got)
		}
	}
}

func TestClassString(t *testing.T) {
	if Transient.String() != "transient" || Permanent.String() != "permanent" {
		t.Fatalf("names: %q %q", Transient, Permanent)
	}
}

func TestMatchTopic(t *testing.T) {
	cases := []struct {
		pattern, topic string
		want           bool
	}{
		{"core.notification.created", "core.notification.created", true},
		{"core.notification.created", "core.notification.read", false},
		{"core.*", "core.proposal.created", true},
		{"core.*", "tea.leaf_ticket.created", false},
		{"app.shrimp.*", "app.shrimp.pond.created", true},
		{"app.shrimp.*", "app.shrimp", false},
		{"app.shrimp.*", "app.shrimpx.pond.created", false},
		{"*", "anything.at.all", true},
	}
	for _, c := range cases {
		if got := MatchTopic(c.pattern, c.topic); got != c.want {
			t.Errorf("MatchTopic(%q, %q) = %v, want %v", c.pattern, c.topic, got, c.want)
		}
	}
}

func TestAllowedTarget(t *testing.T) {
	allowed := map[string]bool{"n8n": true, "web": true}
	ok := []string{"http://n8n:5678/webhook/outbox-notification", "http://web:3000/api/x", "http://web/y", "http://N8N:5678/x", "http://Web/y"}
	for _, u := range ok {
		if err := CheckTarget(u, allowed); err != nil {
			t.Errorf("CheckTarget(%q) = %v, want nil", u, err)
		}
	}
	bad := []string{
		"https://n8n:5678/x",            // scheme
		"http://example.com/x",          // host
		"http://169.254.169.254/latest", // metadata address
		"http://localhost:3000/x",       // not on the list
		"http://n8n.evil.com/x",         // suffix trick
		"http://user:pw@n8n:5678/x",     // credentials
		"http://n8n@evil.com/x",         // userinfo trick
		"http://evil.com#@n8n/x",        // fragment trick
		"http:///x", "", "n8n:5678/x", "ftp://n8n/x",
	}
	for _, u := range bad {
		if err := CheckTarget(u, allowed); err == nil {
			t.Errorf("CheckTarget(%q) = nil, want an error", u)
		}
	}
}

func TestParseAllowedHosts(t *testing.T) {
	got := ParseAllowedHosts(" N8N, web ,,Stub-1 ")
	if len(got) != 3 || !got["n8n"] || !got["web"] || !got["stub-1"] {
		t.Fatalf("got %v", got)
	}
	if def := ParseAllowedHosts(""); len(def) != 2 || !def["n8n"] || !def["web"] {
		t.Fatalf("default = %v", def)
	}
}
