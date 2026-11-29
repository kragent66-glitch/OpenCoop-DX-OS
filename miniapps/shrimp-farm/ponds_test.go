// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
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

func f(v float64) *float64 { return &v }

func TestAssessWater(t *testing.T) {
	cases := []struct {
		name string
		do   *float64
		ph   *float64
		want WaterStatus
	}{
		{"no readings", nil, nil, StatusOK},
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
		if got := Assess(Latest{DissolvedOxygen: c.do, PH: c.ph}); got != c.want {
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
