// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestValidPondCode(t *testing.T) {
	valid := []string{"A1", "a", "B-2", "pond_3", "0", strings.Repeat("x", 40)}
	for _, code := range valid {
		if !ValidPondCode(code) {
			t.Errorf("%q should be valid", code)
		}
	}
	invalid := []string{"", "a/b", "a+b", "#", "-a", "_a", "a b", "a.b", "a?b", "a%2fb", "A1\n", strings.Repeat("x", 41), "ao nuôi"}
	for _, code := range invalid {
		if ValidPondCode(code) {
			t.Errorf("%q should be refused", code)
		}
	}
}

// f is a reading taken just now; old is one taken a day ago.
func f(v float64) *Sample   { return &Sample{Value: v, At: testNow} }
func old(v float64) *Sample { return &Sample{Value: v, At: testNow.Add(-24 * time.Hour)} }

func TestAssessWater(t *testing.T) {
	cases := []struct {
		name string
		do   *Sample
		ph   *Sample
		want WaterStatus
	}{
		{"no readings", nil, nil, StatusUnknown},
		{"old readings are not judged", old(1), old(9), StatusStale},
		{"old oxygen does not alarm, and a current pH does not make the pond fine", old(1), f(8), StatusStale},
		{"missing oxygen and a current pH is not fine either", nil, f(8), StatusUnknown},
		{"current oxygen, no pH", f(6), nil, StatusOK},
		{"current pH out of range still warns without oxygen", nil, f(9), StatusWarn},
		{"a reading 60 minutes old still counts", &Sample{Value: 3, At: testNow.Add(-60 * time.Minute)}, nil, StatusAlert},
		{"a reading 61 minutes old does not", &Sample{Value: 3, At: testNow.Add(-61 * time.Minute)}, nil, StatusStale},
		{"a reading with no time counts as old", &Sample{Value: 3}, nil, StatusStale},
		{"oxygen below 4", f(3.9), f(8), StatusAlert},
		{"oxygen exactly 4", f(4), f(8), StatusOK},
		{"oxygen low wins over ph", f(2), f(9), StatusAlert},
		{"ph below 7.5", f(6), f(7.4), StatusWarn},
		{"ph above 8.5", f(6), f(8.6), StatusWarn},
		{"ph lower bound", f(6), f(7.5), StatusOK},
		{"ph upper bound", f(6), f(8.5), StatusOK},
		{"only ph out of range", nil, f(9), StatusWarn},
	}
	for _, c := range cases {
		if got := Assess(Latest{DissolvedOxygen: c.do, PH: c.ph}, testNow); got != c.want {
			t.Errorf("%s: got %v, want %v", c.name, got, c.want)
		}
	}
}

func TestSummarize(t *testing.T) {
	if s := Summarize(nil); s.Count != 0 {
		t.Errorf("empty = %+v", s)
	}
	newest := time.Date(2026, 11, 30, 10, 0, 0, 0, time.UTC)
	s := Summarize([]Reading{{TS: newest, Value: 6}, {TS: newest.Add(-time.Hour), Value: 2}, {TS: newest.Add(-2 * time.Hour), Value: 4}})
	if s.Count != 3 || s.Min != 2 || s.Max != 6 || s.Avg != 4 || s.Latest != 6 || !s.LatestAt.Equal(newest) {
		t.Errorf("summary = %+v", s)
	}
}

func TestAverageOf(t *testing.T) {
	if _, ok := AverageOf(nil); ok {
		t.Error("no readings must give no average")
	}
	if avg, ok := AverageOf([]Reading{{Value: 3}, {Value: 4}}); !ok || avg != 3.5 {
		t.Errorf("avg = %v, %v", avg, ok)
	}
}

func TestDescribeMarksMissingAndOldReadings(t *testing.T) {
	cases := []struct {
		name   string
		sample *Sample
		want   string
	}{
		{"none", nil, "Chưa có số đo"},
		{"current", f(5.25), "5.2"},
		{"old", old(3), "Số đo cũ: 3.0 lúc 10:00 29/11"},
		{"old without a time", &Sample{Value: 2}, "Số đo cũ: 2.0"},
	}
	for _, c := range cases {
		if got := describe(c.sample, testNow); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

// The alert the core uses to emit an event and the threshold the worker judges by are one number, written twice.
func TestLowOxygenMatchesManifest(t *testing.T) {
	manifest, err := os.ReadFile("app.yaml")
	if err != nil {
		t.Fatal(err)
	}
	found := regexp.MustCompile(`name: dissolved_oxygen,[^}]*alert: \{ below: ([0-9.]+) \}`).FindSubmatch(manifest)
	if found == nil {
		t.Fatal("app.yaml: dissolved_oxygen has no alert.below")
	}
	if below, err := strconv.ParseFloat(string(found[1]), 64); err != nil || below != lowOxygenMgL {
		t.Errorf("alert.below = %s, lowOxygenMgL = %v", found[1], lowOxygenMgL)
	}
}
