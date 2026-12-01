// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// There is no database in the unit tests, so the SQL is checked as text: every statement is a constant,
// takes its values as $n parameters, and is bound to the cooperative in $1.
func TestEveryStatementIsParameterisedAndFilteredByCooperative(t *testing.T) {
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

func TestEveryStatementOfTheFileIsListed(t *testing.T) {
	// A statement added to store.go and left out of allSQL would escape the checks above.
	data, err := os.ReadFile("store.go")
	if err != nil {
		t.Fatal(err)
	}
	declared := regexp.MustCompile(`(?m)^\s*(sql\w+)\s+=`).FindAllStringSubmatch(string(data), -1)
	listed := regexp.MustCompile(`(?s)var allSQL = \[\]string\{(.*?)\n\}`).FindStringSubmatch(string(data))
	if listed == nil {
		t.Fatal("allSQL not found")
	}
	for _, d := range declared {
		if !regexp.MustCompile(`\b` + d[1] + `\b`).MatchString(listed[1]) {
			t.Errorf("%s is not in allSQL", d[1])
		}
	}
	if len(declared) != len(allSQL) {
		t.Errorf("%d statements declared, %d listed", len(declared), len(allSQL))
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

func readMigration(t *testing.T) string {
	t.Helper()
	data, err := os.ReadFile("migrations/001_init.sql")
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestMigrationGivesEveryTableACooperativeColumn(t *testing.T) {
	tables := regexp.MustCompile(`(?s)CREATE TABLE (\w+) \((.*?)\n\);`).FindAllStringSubmatch(readMigration(t), -1)
	want := []string{"plots", "seasons", "plantings", "stages", "input_logs", "water_readings", "harvest_lots"}
	var got []string
	for _, table := range tables {
		got = append(got, table[1])
		if !regexp.MustCompile(`(?m)^\s*htx_code\s+text\s+NOT NULL`).MatchString(table[2]) {
			t.Errorf("table %s has no htx_code text NOT NULL", table[1])
		}
	}
	if strings.Join(got, " ") != strings.Join(want, " ") {
		t.Errorf("tables = %v, want %v", got, want)
	}
}

func TestMigrationKeepsTheRulesOfTheSpec(t *testing.T) {
	sql := readMigration(t)
	for _, want := range []string{
		"CHECK (rotation IN ('RICE_ONLY', 'RICE_SHRIMP'))",
		"CHECK (rotation = 'RICE_SHRIMP' OR shrimp_pond_code IS NULL)", // RICE_ONLY cannot carry a pond
		"UNIQUE (htx_code, plot_code, measured_on)",                    // one AWD reading per plot per day
		"CHECK ((source = 'message') = (approved_by_sub IS NOT NULL))", // a message reading names its approver
		"CHECK (duration_days BETWEEN 80 AND 150)",
		"CHECK (level_cm BETWEEN -50 AND 50)",
		"CHECK (weight_kg BETWEEN 1 AND 200000)",
		"CHECK (moisture_pct BETWEEN 5 AND 40)",
		"CREATE INDEX stages_due ON stages (htx_code, planned_on) WHERE done_on IS NULL",
	} {
		if !strings.Contains(sql, want) {
			t.Errorf("missing: %s", want)
		}
	}
}

// Review Focus: a closed season must not be raced by a write that read it as open. The writers share the season row, CloseSeason
// updates it, so a writer that started before the close finishes first and the next one sees CLOSED.
func TestSeasonWritersLockTheSeasonRowFirst(t *testing.T) {
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, "store.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	first := map[string]string{ // method -> the first helper or statement it must use
		"AddPlanting": "lockSeason",
		"AddInput":    "lockSeason",
		"tryLot":      "lockSeason",
		"AddReading":  "lockPlot", // a reading is on the plot, not on the season
		"SaveSeason":  "sqlLockSeasonForUpdate",
	}
	for _, decl := range file.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok || first[fn.Name.Name] == "" {
			continue
		}
		type use struct {
			pos  token.Pos
			name string
		}
		var uses []use
		ast.Inspect(fn.Body, func(n ast.Node) bool {
			if id, ok := n.(*ast.Ident); ok && (strings.HasPrefix(id.Name, "sql") || id.Name == "lockSeason" || id.Name == "lockPlot") {
				uses = append(uses, use{id.Pos(), id.Name})
			}
			return true
		})
		sort.Slice(uses, func(i, j int) bool { return uses[i].pos < uses[j].pos })
		if len(uses) == 0 || uses[0].name != first[fn.Name.Name] {
			t.Errorf("%s must start with %s, its statements are in the order %v", fn.Name.Name, first[fn.Name.Name], uses)
		}
		delete(first, fn.Name.Name)
	}
	if len(first) != 0 {
		t.Errorf("methods not found: %v", first)
	}
	if !strings.HasSuffix(sqlLockSeason, "FOR SHARE") || !strings.HasSuffix(sqlLockSeasonForUpdate, "FOR UPDATE") || !strings.HasSuffix(sqlLockPlot, "FOR SHARE") {
		t.Errorf("lock statements:\n%s\n%s\n%s", sqlLockSeason, sqlLockSeasonForUpdate, sqlLockPlot)
	}
	// Lock order is season, then plot, then the planting rows: a path that takes both takes the season first.
	data, _ := os.ReadFile("store.go")
	for _, name := range []string{"AddPlanting", "AddInput", "tryLot"} {
		body := string(data[strings.Index(string(data), "func (s *PgStore) "+name+"("):])
		body = body[:strings.Index(body, "\n}\n")]
		i, j := strings.Index(body, "lockSeason("), strings.Index(body, "lockPlot(")
		if i < 0 || j < 0 || i > j {
			t.Errorf("%s must lock the season before the plot", name)
		}
	}
}

// A farmer's scope is judged on the locked plot row, so the lock statement reads the household account.
func TestPlotLockReadsTheHouseholdAccount(t *testing.T) {
	if !strings.Contains(sqlLockPlot, "household_user_id") || !strings.Contains(sqlLockPlot, "household_id") {
		t.Errorf("sqlLockPlot does not read the household:\n%s", sqlLockPlot)
	}
}

// The lock-then-read logic needs READ COMMITTED, so every transaction asks for it and a role default cannot change it.
func TestTransactionsPinReadCommitted(t *testing.T) {
	data, err := os.ReadFile("store.go")
	if err != nil {
		t.Fatal(err)
	}
	body := string(data[strings.Index(string(data), "func (s *PgStore) inTx("):])
	body = body[:strings.Index(body, "\n}\n")]
	if !strings.Contains(body, "pgx.TxOptions{IsoLevel: pgx.ReadCommitted}") || !strings.Contains(body, "BeginTx") {
		t.Errorf("inTx does not pin READ COMMITTED:\n%s", body)
	}
}

// Every write that takes a hook runs it after the data writes and before the commit, through runHook (so an error is *CoreNotAccepted).
func TestHookRunsThroughRunHookInsideTheTransaction(t *testing.T) {
	data, _ := os.ReadFile("store.go")
	for _, name := range []string{"AddReading", "tryLot"} {
		body := string(data[strings.Index(string(data), "func (s *PgStore) "+name+"("):])
		body = body[:strings.Index(body, "\n}\n")]
		if !strings.Contains(body, "runHook(ctx, hook") || strings.Index(body, "inTx(") > strings.Index(body, "runHook(") {
			t.Errorf("%s does not call runHook inside inTx", name)
		}
	}
}

// Caps are checked before the transaction, so a value under the column's own limit is a RuleError, not a database error; no pool is needed.
func TestCapsReturnARuleErrorBeforeTheDatabase(t *testing.T) {
	var store PgStore
	ctx := context.Background()
	var rule *RuleError
	var window *WindowError
	if _, err := store.AddInput(ctx, "MX", InputInput{SeasonCode: "S", PlotCode: "R1", AppliedOn: "2026-12-01", Kind: "SEED", Product: "x", Unit: "kg", Amount: 999999999.5}, "2026-12-01"); !errors.As(err, &rule) {
		t.Errorf("amount 999999999.5: %v", err)
	}
	if _, err := store.AddLot(ctx, "MX", LotInput{SeasonCode: "S", PlotCode: "R1", HarvestedOn: "2026-12-01", WeightKg: 200001}, "2026-12-01", nil); !errors.As(err, &rule) {
		t.Errorf("weight 200001: %v", err)
	}
	if _, err := store.AddReading(ctx, "MX", ReadingInput{PlotCode: "R1", MeasuredOn: "2026-12-01", LevelCm: 51, Source: "form"}, "2026-12-01", nil); !errors.As(err, &rule) {
		t.Errorf("level 51: %v", err)
	}
	if err := store.AddPlanting(ctx, "MX", Planting{SeasonCode: "S", PlotCode: "R1", Variety: "ST25", DurationDays: 151, SowedOn: "2026-12-01"}, "2026-12-01", "u", "n"); !errors.As(err, &rule) {
		t.Errorf("duration 151: %v", err)
	}
	// The window is checked first: a date outside it is a WindowError whatever the rest holds.
	if _, err := store.AddReading(ctx, "MX", ReadingInput{PlotCode: "R1", MeasuredOn: "2026-11-27", LevelCm: 0, Source: "form"}, "2026-12-01", nil); !errors.As(err, &window) || window.Min != "2026-11-28" || window.Max != "2026-12-01" {
		t.Errorf("reading 4 days back: %v", err)
	}
	if _, err := store.AddInput(ctx, "MX", InputInput{AppliedOn: "2026-12-02", Kind: "SEED", Product: "x", Unit: "kg", Amount: 1}, "2026-12-01"); !errors.As(err, &window) {
		t.Errorf("input dated tomorrow: %v", err)
	}
	if _, err := store.AddLot(ctx, "MX", LotInput{HarvestedOn: "2026-11-23", WeightKg: 1}, "2026-12-01", nil); !errors.As(err, &window) {
		t.Errorf("lot 8 days back: %v", err)
	}
}

// The guard of the Postgres tests reads the parsed DSN, so ?host= or a fallback host cannot point it elsewhere.
func TestLocalDSNRefusesEverythingButLocalHosts(t *testing.T) {
	for dsn, want := range map[string]bool{
		"postgresql://u:p@127.0.0.1:5432/db":                true,
		"postgresql://u:p@localhost/db":                     true,
		"postgresql://u:p@db.example.com:5432/db":           false,
		"postgresql://u:p@127.0.0.1/db?host=db.example.com": false,
		"postgresql://u:p@localhost/db?host=10.0.0.5":       false,
		"postgresql://u:p@127.0.0.1/db?hostaddr=10.0.0.5":   false,
		"postgresql://u:p@127.0.0.1,db.example.com/db":      false,
		"host=db.example.com user=u dbname=db":              false,
		"host=127.0.0.1 user=u dbname=db":                   true,
		"postgresql://u:p@/db?host=/var/run/postgresql":     false,
		"not a dsn \x00": false,
	} {
		if got := localDSN(dsn); got != want {
			t.Errorf("localDSN(%q) = %v, want %v", dsn, got, want)
		}
	}
}

// The readings list counts days from the "today" the route passes (the same day the writes use), not from the database clock.
func TestReadingsListCountsFromTheGivenDay(t *testing.T) {
	if strings.Contains(sqlListReadings, "now()") || strings.Contains(sqlListReadings, "Asia/Ho_Chi_Minh") || !strings.Contains(sqlListReadings, "$4::date - $3::int") {
		t.Errorf("sqlListReadings:\n%s", sqlListReadings)
	}
}
