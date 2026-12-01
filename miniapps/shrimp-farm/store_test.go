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
	if len(allSQL) != 75 {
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
	var data []byte
	for _, file := range []string{"migrations/001_init.sql", "migrations/002_canals_and_plans.sql", "migrations/003_seed_batches.sql", "migrations/004_pond_health.sql", "migrations/005_harvest_sales.sql"} {
		part, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		data = append(data, part...)
	}
	tables := regexp.MustCompile(`(?s)CREATE TABLE (\w+) \((.*?)\n\);`).FindAllStringSubmatch(string(data), -1)
	if len(tables) != 17 {
		t.Fatalf("tables = %d, want the 17 tables of migrations 001 to 005", len(tables))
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

func TestMigrationKeepsThePondsOfVersionOneValid(t *testing.T) {
	data, err := os.ReadFile("migrations/002_canals_and_plans.sql")
	if err != nil {
		t.Fatal(err)
	}
	// Every column added to ponds either allows NULL or has a default, or the migration fails on a table with rows.
	for _, line := range regexp.MustCompile(`(?m)^\s*ADD COLUMN .*$`).FindAllString(string(data), -1) {
		if !strings.Contains(line, " NULL") && !strings.Contains(line, "DEFAULT") {
			t.Errorf("a new column of ponds has neither NULL nor a default: %s", line)
		}
		if strings.Contains(line, "NOT NULL") && !strings.Contains(line, "DEFAULT") {
			t.Errorf("NOT NULL without a default: %s", line)
		}
	}
}

func TestThePondFormNeverWritesTheGateColumns(t *testing.T) {
	// disease_lock and withdrawal_until belong to the disease reports and the drug log, not to the pond form.
	for _, column := range []string{"disease_lock", "withdrawal_until"} {
		if strings.Contains(sqlSavePond, column) {
			t.Errorf("the pond upsert writes %s:\n%s", column, sqlSavePond)
		}
	}
}

func TestThePlanCheckLocksTheCanalAndComparesBothEnds(t *testing.T) {
	if !strings.HasSuffix(sqlLockCanalOfPond, "FOR UPDATE OF c") {
		t.Errorf("the plan check does not lock the canal row:\n%s", sqlLockCanalOfPond)
	}
	if !strings.Contains(sqlPlanClash, "pl.intake_from <= $4::date AND $3::date <= pl.intake_to") || !strings.Contains(sqlPlanClash, "pl.status = 'PLANNED'") {
		t.Errorf("the overlap test is not the inclusive one on PLANNED plans:\n%s", sqlPlanClash)
	}
}

func TestSeedBatchesPointOnlyAtTheirOwnCooperative(t *testing.T) {
	data, err := os.ReadFile("migrations/003_seed_batches.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, fk := range []string{
		"FOREIGN KEY (htx_code, cert_id) REFERENCES quarantine_certs (htx_code, id)",
		"FOREIGN KEY (htx_code, plan_id) REFERENCES crop_plans (htx_code, id)",
		"FOREIGN KEY (htx_code, hatchery_code) REFERENCES hatcheries (htx_code, code)",
		"FOREIGN KEY (htx_code, pond_code) REFERENCES ponds (htx_code, code)",
	} {
		if !strings.Contains(string(data), fk) {
			t.Errorf("missing %s", fk)
		}
	}
}

func TestWithdrawalIsSetAgainFromTheUncorrectedDrugLines(t *testing.T) {
	for _, want := range []string{"max(e.event_on + e.withdrawal_days)", "e.kind = 'DRUG'", "NOT EXISTS (SELECT 1 FROM pond_events c WHERE c.htx_code = e.htx_code AND c.corrects_id = e.id)"} {
		if !strings.Contains(sqlSetWithdrawal, want) {
			t.Errorf("sqlSetWithdrawal lacks %q", want)
		}
	}
	if !strings.HasSuffix(sqlLockPond, "FOR UPDATE") {
		t.Error("the pond row is not locked before withdrawal_until is set again")
	}
}
