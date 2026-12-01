// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"go/ast"
	"go/parser"
	"go/token"
	"math"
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

// Review Focus 1, the part CI can run: the lot, spray and void paths take the block row lock before they read the
// sprays or the lots. The order of the statements is read from the source of each method.
func TestLockPathsTakeTheBlockLockBeforeAnyRead(t *testing.T) {
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, "store.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	lockers := map[string][]string{ // method -> the lock helper it must call first, and the statement it uses
		"tryLot":      {"lockBlock"},
		"RecordSpray": {"lockBlock"},
		"VoidSpray":   {"sqlLockBlockOfSpray"},
	}
	for _, decl := range file.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok || lockers[fn.Name.Name] == nil {
			continue
		}
		type use struct {
			pos  token.Pos
			name string
		}
		var uses []use
		ast.Inspect(fn.Body, func(n ast.Node) bool {
			if id, ok := n.(*ast.Ident); ok && (strings.HasPrefix(id.Name, "sql") || id.Name == "lockBlock" || id.Name == "recomputeBreach") {
				uses = append(uses, use{id.Pos(), id.Name})
			}
			return true
		})
		sort.Slice(uses, func(i, j int) bool { return uses[i].pos < uses[j].pos })
		if len(uses) == 0 || uses[0].name != lockers[fn.Name.Name][0] {
			t.Errorf("%s must start with %s, its statements are in the order %v", fn.Name.Name, lockers[fn.Name.Name][0], uses)
		}
		delete(lockers, fn.Name.Name)
	}
	if len(lockers) != 0 {
		t.Errorf("methods not found: %v", lockers)
	}
	// lockBlock runs exactly sqlLockBlock, and both lock statements lock the row of the block.
	if !strings.Contains(sqlLockBlock, "FROM orchard_blocks WHERE htx_code = $1 AND code = $2 FOR UPDATE") {
		t.Errorf("sqlLockBlock:\n%s", sqlLockBlock)
	}
	if !strings.HasSuffix(sqlLockBlockOfSpray, "FOR UPDATE OF b") || !strings.Contains(sqlLockBlockOfSpray, "JOIN orchard_blocks b") {
		t.Errorf("sqlLockBlockOfSpray:\n%s", sqlLockBlockOfSpray)
	}
	data, _ := os.ReadFile("store.go")
	body := string(data[strings.Index(string(data), "func lockBlock("):])
	body = body[:strings.Index(body, "\n}\n")]
	if !strings.Contains(body, "sqlLockBlock") {
		t.Error("lockBlock does not run sqlLockBlock")
	}
}

func TestTheLotPathReadsEverySprayOfTheBlockWhateverItsDate(t *testing.T) {
	if strings.Contains(sqlLiveSprays, "sprayed_on") && strings.Contains(strings.SplitN(sqlLiveSprays, "WHERE", 2)[1], "sprayed_on") {
		t.Errorf("the spray read of the gate filters on the spray date:\n%s", sqlLiveSprays)
	}
	if !strings.Contains(sqlLiveSprays, "s.voided_at IS NULL") {
		t.Errorf("the gate would count void sprays:\n%s", sqlLiveSprays)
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
	if len(tables) != 5 {
		t.Fatalf("tables = %d, want the five tables of the schema", len(tables))
	}
	for _, table := range tables {
		if !regexp.MustCompile(`(?m)^\s*htx_code\s+text\s+NOT NULL`).MatchString(table[2]) {
			t.Errorf("table %s has no htx_code text NOT NULL", table[1])
		}
	}
}

func TestMigrationHasNoCheckForThePhiGate(t *testing.T) {
	sql := readMigration(t)
	for _, line := range strings.Split(sql, "\n") {
		code, _, _ := strings.Cut(line, "--")
		if strings.Contains(code, "CHECK") && strings.Contains(code, "phi_clear_from") {
			t.Errorf("a CHECK mentions phi_clear_from: %s", line)
		}
	}
	// phi_clear_from stays, as display data.
	if !regexp.MustCompile(`phi_clear_from\s+date\s+NULL`).MatchString(sql) {
		t.Error("phi_clear_from is missing or not nullable display data")
	}
	if !strings.Contains(sql, "no CHECK for the PHI gate") {
		t.Error("the comment that says where the PHI CHECK would be is missing")
	}
}

// M2: the upper bounds sit under the column types (numeric(10,2) and numeric(6,3) round up), so a value just under
// the limit is a RuleError, not a database error. These checks run before the transaction, so no pool is needed.
func TestDoseBoundsStayUnderTheColumnTypes(t *testing.T) {
	var store PgStore
	ctx := context.Background()
	in := SprayInput{BlockCode: "B1", SprayedOn: "2026-12-01", ProductID: "6f2c9a10-1b3d-4e5f-8a01-0000000000c1", DoseUnit: "ML_PER_16L", Tanks: 1, DoseAmount: 99999999.5}
	var rule *RuleError
	if _, err := store.RecordSpray(ctx, "LN", in, "2026-12-01", nil); !errors.As(err, &rule) || rule.MessageVI == "" {
		t.Errorf("dose 99999999.5: %v", err)
	}
	if err := store.SaveIrradiation(ctx, "LN", "LN-XK-20261201-1", Irradiation{Facility: "TT", On: "2026-12-01", DoseKgy: 999.5, CertNo: "x"}, nil); !errors.As(err, &rule) {
		t.Errorf("dose 999.5 kGy: %v", err)
	}
}

// M4: the guard of the Postgres tests reads the parsed DSN, so ?host= or a fallback host cannot point it elsewhere.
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

// M1: the spray path and CloseBatch lock lots in the same order (by lot code), so they cannot wait on each other.
func TestLotsAreLockedByCodeOnBothPaths(t *testing.T) {
	for name, statement := range map[string]string{"close": sqlBatchLotsLock, "spray": sqlLockLots} {
		if !strings.Contains(statement, "ORDER BY") || !strings.Contains(statement, "lot_code") || !strings.HasSuffix(statement, "FOR UPDATE") && !strings.HasSuffix(statement, "FOR UPDATE OF l") {
			t.Errorf("%s path does not lock lots in lot_code order:\n%s", name, statement)
		}
	}
	data, err := os.ReadFile("store.go")
	if err != nil {
		t.Fatal(err)
	}
	body := string(data[strings.Index(string(data), "func recomputeBreach("):])
	body = body[:strings.Index(body, "\n}\n")]
	if i, j := strings.Index(body, "sqlLockLots"), strings.Index(body, "sqlSetBreach"); i < 0 || j < 0 || i > j {
		t.Error("recomputeBreach must lock the lots (sqlLockLots) before it updates them (sqlSetBreach)")
	}
}

// M5: the batch lot list, the count and the lock read lots by export_batch_code; the lot list reads by harvest day.
func TestMigrationIndexesTheLotReads(t *testing.T) {
	sql := readMigration(t)
	for _, want := range []string{
		"CREATE INDEX harvest_lots_batch ON harvest_lots (htx_code, export_batch_code)",
		"CREATE INDEX harvest_lots_day ON harvest_lots (htx_code, harvested_on)",
	} {
		if !strings.Contains(sql, want) {
			t.Errorf("missing %s", want)
		}
	}
}

// M6: the lock-then-read logic needs READ COMMITTED, so every transaction asks for it and a role default cannot change it.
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

// The block lock also reads the household account, so the farmer scope is judged on the locked row.
func TestBlockLockReadsTheHouseholdAccount(t *testing.T) {
	if !strings.Contains(sqlLockBlock, "household_user_id") {
		t.Errorf("sqlLockBlock does not read household_user_id:\n%s", sqlLockBlock)
	}
}

func TestStoreRefusesNonFiniteAndUnstorableDoses(t *testing.T) {
	var store PgStore
	ctx := context.Background()
	var rule *RuleError
	for _, dose := range []float64{math.NaN(), math.Inf(1), math.Inf(-1), 0.004} {
		in := SprayInput{BlockCode: "B1", SprayedOn: "2026-12-01", ProductID: "6f2c9a10-1b3d-4e5f-8a01-0000000000c1", DoseUnit: "ML_PER_16L", Tanks: 1, DoseAmount: dose}
		if _, err := store.RecordSpray(ctx, "LN", in, "2026-12-01", nil); !errors.As(err, &rule) {
			t.Errorf("spray dose %v: %v", dose, err)
		}
	}
	for _, dose := range []float64{math.NaN(), math.Inf(1), math.Inf(-1), 0.0004} {
		if err := store.SaveIrradiation(ctx, "LN", "LN-XK-20261201-1", Irradiation{Facility: "TT", On: "2026-12-01", DoseKgy: dose, CertNo: "x"}, nil); !errors.As(err, &rule) {
			t.Errorf("irradiation dose %v: %v", dose, err)
		}
	}
	for _, day := range []string{"1999-12-31", "0000-01-01", "2101-01-01", "x"} {
		if err := store.SaveIrradiation(ctx, "LN", "LN-XK-20261201-1", Irradiation{Facility: "TT", On: day, DoseKgy: 0.4, CertNo: "x"}, nil); !errors.As(err, &rule) {
			t.Errorf("irradiation day %q: %v", day, err)
		}
	}
}
