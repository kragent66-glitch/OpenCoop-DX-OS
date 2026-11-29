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
	for _, column := range []string{"recorded_by", "created_at"} {
		if strings.Contains(sqlLotFeedings, column) && column == "recorded_by" {
			t.Errorf("the trace query reads %s", column)
		}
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
