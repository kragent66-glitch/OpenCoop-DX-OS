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

func TestEveryStatementIsParameterisedAndFilteredByCooperative(t *testing.T) {
	if len(allSQL) != 24 {
		t.Fatalf("allSQL lists %d statements; add every new statement to it", len(allSQL))
	}
	bound := regexp.MustCompile(`(?i)\bhtx_code = \$1\b`)
	insert := regexp.MustCompile(`(?is)^\s*INSERT INTO \w+ \(htx_code, .*\)\s+VALUES \(\$1, `)
	number := regexp.MustCompile(`\$(\d+)`)
	for _, statement := range allSQL {
		if !bound.MatchString(statement) && !insert.MatchString(statement) {
			t.Errorf("not filtered by htx_code from $1:\n%s", statement)
		}
		for _, bad := range []string{"%s", "%v", "%d", "' +", "+ '", "||"} {
			if strings.Contains(statement, bad) {
				t.Errorf("looks assembled by hand (%q):\n%s", bad, statement)
			}
		}
		seen := map[string]bool{}
		for _, m := range number.FindAllStringSubmatch(statement, -1) {
			seen[m[1]] = true
		}
		for i := 1; i <= len(seen); i++ {
			if !seen[strconv.Itoa(i)] {
				t.Errorf("parameters have a gap at $%d:\n%s", i, statement)
			}
		}
	}
}

func TestMigrationKeepsMoneyWholeAndTheRulesInTheDatabase(t *testing.T) {
	data, err := os.ReadFile("migrations/001_init.sql")
	if err != nil {
		t.Fatal(err)
	}
	sql := string(data)
	tables := regexp.MustCompile(`(?s)CREATE TABLE (\w+) \((.*?)\n\);`).FindAllStringSubmatch(sql, -1)
	if len(tables) != 5 {
		t.Fatalf("tables = %d", len(tables))
	}
	for _, table := range tables {
		if !strings.Contains(table[2], "htx_code") {
			t.Errorf("table %s has no htx_code", table[1])
		}
	}
	for _, col := range regexp.MustCompile(`(?m)^\s+(\w+_vnd)\s+(\w+)`).FindAllStringSubmatch(sql, -1) {
		if col[2] != "bigint" {
			t.Errorf("money column %s is %s", col[1], col[2])
		}
	}
	for _, want := range []string{
		"CHECK (net_vnd = sales_vnd - principal_vnd - interest_vnd - service_fee_vnd)",
		"CHECK (due_on IS NULL OR due_on = issued_on + 7)",
		"CHECK (checked_by_sub = '' OR checked_by_sub <> prepared_by_sub)",
		"CREATE UNIQUE INDEX postings_source ON postings (htx_code, source_app, source_ref) WHERE source_ref <> ''",
	} {
		if !strings.Contains(sql, want) {
			t.Errorf("migration lacks %q", want)
		}
	}
}

func TestTheBoardCheckIsNeverThePreparer(t *testing.T) {
	if !strings.Contains(sqlCheckDistribution, "prepared_by_sub <> $3") || !strings.Contains(sqlApproveDistribution, "status = 'CHECKED'") {
		t.Error("the steps of a distribution are not enforced in SQL")
	}
}
