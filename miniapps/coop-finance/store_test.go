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
	if len(allSQL) != 20 {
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

func TestMigrationKeepsMoneyWholeAndCapsAtFivePercent(t *testing.T) {
	data, err := os.ReadFile("migrations/001_init.sql")
	if err != nil {
		t.Fatal(err)
	}
	sql := string(data)
	tables := regexp.MustCompile(`(?s)CREATE TABLE (\w+) \((.*?)\n\);`).FindAllStringSubmatch(sql, -1)
	if len(tables) != 6 {
		t.Fatalf("tables = %d", len(tables))
	}
	for _, table := range tables {
		if !strings.Contains(table[2], "htx_code") {
			t.Errorf("table %s has no htx_code", table[1])
		}
	}
	for _, col := range regexp.MustCompile(`(\w+_vnd)\s+(\w+)`).FindAllStringSubmatch(sql, -1) {
		if col[2] != "bigint" {
			t.Errorf("money column %s is %s, not bigint", col[1], col[2])
		}
	}
	for _, want := range []string{"max_member_bp > 0 AND max_member_bp <= 500", "max_overdue_bp > 0 AND max_overdue_bp <= 500",
		"CHECK ((status = 'CONFIRMED') = (confirmed_at IS NOT NULL))"} {
		if !strings.Contains(sql, want) {
			t.Errorf("migration lacks %q", want)
		}
	}
	if strings.Contains(sql, "double precision") || strings.Contains(sql, "real") && strings.Contains(sql, " real ") {
		t.Error("a floating point column")
	}
}

func TestTheGatesRunUnderThePoolLock(t *testing.T) {
	if !strings.HasSuffix(sqlLockPool, "FOR UPDATE") {
		t.Errorf("the pool row is not locked:\n%s", sqlLockPool)
	}
	if !strings.Contains(sqlListContracts, "d.status = 'CONFIRMED'") || !strings.Contains(sqlListContracts, "d.status = 'PENDING'") {
		t.Error("the balances do not split confirmed and pending deliveries")
	}
	if !strings.Contains(sqlConfirmDelivery, "status = 'PENDING'") || !strings.Contains(sqlVoidDelivery, "status = 'PENDING'") {
		t.Error("a delivery can be confirmed or voided twice")
	}
}
