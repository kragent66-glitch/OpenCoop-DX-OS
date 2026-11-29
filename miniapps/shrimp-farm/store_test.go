// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// There is no database in the unit tests, so the SQL is checked as text: every statement is a constant,
// takes its values as $n parameters, and is bound to the cooperative in $1.
func TestEveryStatementIsParameterisedAndFilteredByCooperative(t *testing.T) {
	if len(allSQL) != 15 {
		t.Fatalf("allSQL lists %d statements; add every new statement to it", len(allSQL))
	}
	bound := regexp.MustCompile(`(?i)\bhtx_code = \$1\b`)
	insert := regexp.MustCompile(`(?is)^\s*INSERT INTO \w+ \(htx_code, .*\)\s+VALUES \(\$1, `)
	for _, statement := range allSQL {
		if !bound.MatchString(statement) && !insert.MatchString(statement) {
			t.Errorf("not filtered by htx_code from $1:\n%s", statement)
		}
		for _, bad := range []string{"%s", "%v", "%d", "' +", "+ '", "||"} {
			if strings.Contains(statement, bad) {
				t.Errorf("looks assembled by hand (%q):\n%s", bad, statement)
			}
		}
	}
}

func TestEveryParameterNumberIsUsedFromOneWithoutGaps(t *testing.T) {
	number := regexp.MustCompile(`\$(\d+)`)
	for _, statement := range allSQL {
		seen := map[string]bool{}
		for _, m := range number.FindAllStringSubmatch(statement, -1) {
			seen[m[1]] = true
		}
		for i := 1; i <= len(seen); i++ {
			if !seen[strconv.Itoa(i)] {
				t.Errorf("parameters of this statement have a gap at $%d:\n%s", i, statement)
			}
		}
	}
}

func TestTraceQueryNeverSelectsWhoWroteTheLine(t *testing.T) {
	// Only date, feed and amount leave the table; created_at is used to order the lines, and recorded_by_* is not read at all.
	if !strings.HasPrefix(sqlLotFeedings, "SELECT f.fed_on, f.feed_type, f.amount_kg FROM feedings f") {
		t.Errorf("the trace query selects other columns:\n%s", sqlLotFeedings)
	}
	if strings.Contains(sqlLotFeedings, "recorded_by") || !strings.Contains(sqlLotFeedings, "ORDER BY f.fed_on, f.created_at") {
		t.Errorf("unexpected use of columns:\n%s", sqlLotFeedings)
	}
	if !strings.Contains(sqlLotFeedings, "NOT EXISTS") {
		t.Error("the trace query must leave out the lines that a correction replaces")
	}
}

func TestMigrationGivesEveryTableACooperativeColumn(t *testing.T) {
	data, err := os.ReadFile("migrations/001_init.sql")
	if err != nil {
		t.Fatal(err)
	}
	tables := regexp.MustCompile(`(?s)CREATE TABLE (\w+) \((.*?)\n\);`).FindAllStringSubmatch(string(data), -1)
	if len(tables) != 3 {
		t.Fatalf("tables = %d, want ponds, feedings, harvests", len(tables))
	}
	for _, table := range tables {
		if !strings.Contains(table[2], "htx_code") {
			t.Errorf("table %s has no htx_code", table[1])
		}
	}
}

func TestMigrationRefusesASecondCorrectionOfOneLine(t *testing.T) {
	data, err := os.ReadFile("migrations/001_init.sql")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), "CREATE UNIQUE INDEX feedings_one_correction ON feedings (corrects_id) WHERE corrects_id IS NOT NULL") {
		t.Error("the unique index on corrects_id is missing")
	}
}
