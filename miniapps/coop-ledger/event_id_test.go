// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"encoding/json"
	"testing"
)

// The web relay sends core.outbox.id as a decimal string; a JSON number is accepted too, anything else is refused.
func TestEventIDReadsTheRelayStringAndANumber(t *testing.T) {
	for raw, want := range map[string]int64{`"3000000000"`: 3000000000, `42`: 42, `"9223372036854775807"`: 9223372036854775807} {
		var got eventID
		if err := json.Unmarshal([]byte(raw), &got); err != nil || int64(got) != want {
			t.Fatalf("%s: got %d, %v", raw, got, err)
		}
	}
	for _, raw := range []string{`"9223372036854775808"`, `"12a"`, `""`, `"1.5"`, `true`, `"-"`} {
		var got eventID
		if err := json.Unmarshal([]byte(raw), &got); err == nil {
			t.Fatalf("%s: accepted as %d", raw, got)
		}
	}
}
