// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// There is no database in the unit tests, so the SQL is checked as text: every statement is a constant,
// takes its values as $n parameters, and is bound to the cooperative in $1.
func TestEveryStatementIsParameterisedAndFilteredByCooperative(t *testing.T) {
	if len(allSQL) == 0 {
		t.Fatal("allSQL is empty")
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

// Every table of the migrations has htx_code NOT NULL (the CLI refuses the install otherwise), and every foreign key
// names the cooperative first, so a row can never point at a row of another cooperative.
func TestMigrationsKeepEveryRowInsideItsCooperative(t *testing.T) {
	files, err := filepath.Glob("migrations/*.sql")
	if err != nil || len(files) == 0 {
		t.Fatalf("no migrations: %v", err)
	}
	table := regexp.MustCompile(`(?s)CREATE TABLE (\w+) \((.*?)\n\);`)
	foreign := regexp.MustCompile(`FOREIGN KEY \(([^)]*)\)`)
	for _, file := range files {
		raw, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range table.FindAllStringSubmatch(string(raw), -1) {
			name, body := m[1], m[2]
			if !regexp.MustCompile(`htx_code\s+text\s+NOT NULL`).MatchString(body) {
				t.Errorf("%s: table %s has no htx_code text NOT NULL", file, name)
			}
			for _, fk := range foreign.FindAllStringSubmatch(body, -1) {
				if !strings.HasPrefix(fk[1], "htx_code, ") {
					t.Errorf("%s: table %s has a foreign key without the cooperative: (%s)", file, name, fk[1])
				}
			}
		}
	}
}
