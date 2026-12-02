// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Block is one orchard block of a household. Its code is unique in the cooperative.
type Block struct {
	Code            string
	Name            string
	HouseholdID     string // core.households.id, "" when no household is set
	HouseholdUserID string // the household's account, copied when the household is set; "" when none
	AreaM2          int
	TreeCount       int
	Variety         string
	PUC             string // planting-area code
	GlobalGAP       string // certificate number
	Active          bool
}

// Product is one pesticide of the cooperative's catalogue. Only an approved one can be chosen for a spray.
type Product struct {
	ID               string
	Name             string
	ActiveIngredient string
	PhiDays          int
	Approved         bool
}

// Spray is one line of the spray log. PhiDays is copied from the product when the line is written.
type Spray struct {
	ID             string
	BlockCode      string
	SprayedOn      string
	ProductID      string
	ProductName    string
	DoseAmount     float64
	DoseUnit       string // ML_PER_16L or G_PER_16L
	Tanks          int
	PhiDays        int
	PhiUntil       string // the earliest day the block may be harvested
	RecordedBySub  string
	RecordedByName string
	Voided         bool
}

// HarvestLot is one harvest of a block. PhiClearFrom is display data: the latest phi_until the gate saw.
type HarvestLot struct {
	Code            string
	BlockCode       string
	HarvestedOn     string
	QuantityKg      int
	PUC             string
	GlobalGAP       string
	PhiClearFrom    string
	PhiBreach       bool
	ExportBatchCode string
	Source          string // "form" or "message"
	RecordedBySub   string
	RecordedByName  string
	ApprovedBySub   string
}

// Irradiation is the irradiation record of an export batch: all four fields or none.
type Irradiation struct {
	Facility string
	On       string
	DoseKgy  float64
	CertNo   string
}

// ExportBatch is one consignment of harvest lots to one market.
type ExportBatch struct {
	Code          string
	Market        string
	PackhouseCode string
	Status        string // "OPEN" or "CLOSED"
	Irradiation   *Irradiation
	ClosedBySub   string
}

var exportMarkets = map[string]bool{"CN": true, "JP": true, "US": true, "AU": true, "EU": true, "KR": true, "OTHER": true}

// SprayInput, LotInput and BatchInput carry what a form or an action sends.
type SprayInput struct {
	BlockCode, SprayedOn, ProductID string
	DoseAmount                      float64
	DoseUnit                        string
	Tanks                           int
	RecordedBySub, RecordedByName   string
	OwnerSub                        string // set for a farmer: the block must belong to the household whose account is this sub
}

type LotInput struct {
	BlockCode, HarvestedOn                               string
	QuantityKg                                           int
	Source, RecordedBySub, RecordedByName, ApprovedBySub string
	OwnerSub                                             string // as in SprayInput
}

type BatchInput struct {
	Market, PackhouseCode, CreatedBySub, CreatedByName string
}

// SprayResult: the saved spray and the lots it newly put inside their period (PHI_BREACH_FOUND).
type SprayResult struct {
	Spray    Spray
	Breached []string
}

// VoidResult: the lots newly flagged and the lots whose flag was lifted when the spray was voided (PHI_BREACH_CLEARED).
type VoidResult struct {
	Breached, Cleared []string
}

// PhiVerdict is the read-only answer of the gate. Known is false when the block does not exist.
type PhiVerdict struct {
	Known, Active, OK bool
	Until, Product    string
}

// Overview is the four numbers of the dashboard.
type Overview struct{ ActiveBlocks, BlocksInPhi, Kg30Days, OpenBatches int }

// PhiEnding is a block whose last interval ends on a given day.
type PhiEnding struct{ BlockCode, Until string }

// TxResult is what a transaction wrote, handed to its TxHook: the audit entries are built from it. Only the fields of
// the method that ran are set.
type TxResult struct {
	Spray    *Spray       // RecordSpray: the line written
	SprayID  string       // RecordSpray and VoidSpray: the spray the flags below come from
	Lot      *HarvestLot  // RecordLot: the lot written
	Breached []string     // RecordSpray and VoidSpray: codes of the lots newly flagged
	Cleared  []string     // VoidSpray: codes of the lots whose flag was lifted
	Batch    *ExportBatch // CloseBatch: the batch as closed
	Lots     []HarvestLot // CloseBatch: its lots

	BreachedIn  map[string]LotBatch // RecordSpray and VoidSpray: for each newly flagged lot that sits in an export batch, that batch
	Product     *Product            // SaveProduct and SetApproval: the product as saved
	Previous    *Product            // SaveProduct and SetApproval: the product before; nil for a new one
	BatchCode   string              // SaveIrradiation: the batch
	Irradiation *Irradiation        // SaveIrradiation: the record saved
}

// LotBatch is the export batch a lot sits in and whether it is already closed.
type LotBatch struct {
	Code   string
	Closed bool
}

// TxHook runs inside the transaction of a mutating method, after the data writes and before the commit (the audit
// entries, the event). An error rolls everything back and comes out as *CoreNotAccepted.
type TxHook func(ctx context.Context, written TxResult) error

// Typed errors. The handlers of tasks 4b and 4c map them to a status and a Vietnamese message.
type WindowError struct{ Field, Min, Max string }

func (e *WindowError) Error() string {
	return fmt.Sprintf("Ngày %s phải từ %s đến %s.", e.Field, e.Min, e.Max)
}

// NotYourBlockError: a farmer wrote on a block that is not their household's (judged on the locked row).
type NotYourBlockError struct{ Block string }

func (e *NotYourBlockError) Error() string {
	return "Bạn chỉ ghi được trên khối vườn của hộ mình."
}

type PhiBlockedError struct{ Block, Until, Product string }

func (e *PhiBlockedError) Error() string { return e.text() }

// text is the sentence of the page and of the check, with the day as dd/mm/yyyy.
func (e *PhiBlockedError) text() string {
	until := e.Until
	if len(until) == 10 {
		until = until[8:] + "/" + until[5:7] + "/" + until[:4]
	}
	return fmt.Sprintf("Khối %s còn trong thời gian cách ly đến %s (thuốc %s); chưa thu được.", e.Block, until, e.Product)
}

type RuleError struct{ MessageVI string }

func (e *RuleError) Error() string { return e.MessageVI }

// DuplicateKeyRetry: a lot or batch code kept clashing with a concurrent writer.
type DuplicateKeyRetry struct{}

func (e *DuplicateKeyRetry) Error() string { return "không đánh số được mã, thử lại" }

// CoreNotAccepted: the core did not take the audit entry or the event, so nothing was written.
type CoreNotAccepted struct{ Err error }

func (e *CoreNotAccepted) Error() string { return "Lõi chưa nhận được, chưa ghi; thử lại" }
func (e *CoreNotAccepted) Unwrap() error { return e.Err }

// Store is everything the handlers need from the database. Every method takes the cooperative first.
type Store interface {
	Blocks(ctx context.Context, htx string) ([]Block, error)
	Block(ctx context.Context, htx, code string) (Block, bool, error)
	SaveBlock(ctx context.Context, htx string, b Block) error // creates or updates; saving brings a stopped block back
	DeactivateBlock(ctx context.Context, htx, code string) error

	Products(ctx context.Context, htx string) ([]Product, error)
	SaveProduct(ctx context.Context, htx string, p Product, hook TxHook) (Product, error) // by name; a new product starts approved
	SetApproval(ctx context.Context, htx, id string, approved bool, hook TxHook) error

	Sprays(ctx context.Context, htx, blockCode string, limit int) ([]Spray, error) // blockCode "" means every block
	RecordSpray(ctx context.Context, htx string, in SprayInput, today string, hook TxHook) (SprayResult, error)
	VoidSpray(ctx context.Context, htx, id, reason, bySub string, hook TxHook) (VoidResult, error)

	Lots(ctx context.Context, htx string, limit int) ([]HarvestLot, error)
	// HarvestWeight is the weight of the lots harvested in [from, to), nil when there are none.
	HarvestWeight(ctx context.Context, htx string, from, to time.Time) (*float64, error)
	RecordLot(ctx context.Context, htx string, in LotInput, today string, hook TxHook) (HarvestLot, error)
	PhiClear(ctx context.Context, htx, blockCode, day string) (PhiVerdict, error) // read only, takes no lock

	CreateBatch(ctx context.Context, htx string, in BatchInput, today string) (ExportBatch, error)
	Batch(ctx context.Context, htx, code string) (ExportBatch, []HarvestLot, bool, error)
	Batches(ctx context.Context, htx string) ([]ExportBatch, error)
	AddLot(ctx context.Context, htx, batch, lot string) error
	RemoveLot(ctx context.Context, htx, batch, lot string) error
	SaveIrradiation(ctx context.Context, htx, batch string, r Irradiation, hook TxHook) error
	CloseBatch(ctx context.Context, htx, batch, bySub string, hook TxHook) (ExportBatch, []HarvestLot, error)

	Overview(ctx context.Context, htx, today string) (Overview, error)
	// DueTomorrow lists the active blocks whose latest phi_until is the given day and that have no lot dated that day.
	DueTomorrow(ctx context.Context, htx, tomorrow string, limit int) ([]PhiEnding, error)
	// Seed writes the demo of spec 4.6 relative to today, only when the cooperative has no block yet; no window checks.
	Seed(ctx context.Context, htx, today string) (SeedCounts, error)
}

const (
	blockColumns = `code, name, COALESCE(household_id, ''), COALESCE(household_user_id, ''), area_m2, tree_count, variety, puc_code, globalgap_cert_no, active`

	sqlListBlocks = `SELECT ` + blockColumns + ` FROM orchard_blocks WHERE htx_code = $1 ORDER BY code`
	sqlGetBlock   = `SELECT ` + blockColumns + ` FROM orchard_blocks WHERE htx_code = $1 AND code = $2`
	sqlSaveBlock  = `INSERT INTO orchard_blocks (htx_code, code, name, household_id, household_user_id, area_m2, tree_count, variety, puc_code, globalgap_cert_no)
VALUES ($1, $2, $3, NULLIF($4, ''), NULLIF($5, ''), $6, $7, $8, $9, $10)
ON CONFLICT (htx_code, code) DO UPDATE SET name = EXCLUDED.name, household_id = EXCLUDED.household_id, household_user_id = EXCLUDED.household_user_id,
  area_m2 = EXCLUDED.area_m2, tree_count = EXCLUDED.tree_count, variety = EXCLUDED.variety, puc_code = EXCLUDED.puc_code,
  globalgap_cert_no = EXCLUDED.globalgap_cert_no, active = true`
	sqlDeactivateBlock = `UPDATE orchard_blocks SET active = false WHERE htx_code = $1 AND code = $2`

	// The block row lock. The lot, spray and void paths run it before they read spray_logs or harvest_lots (store_test.go pins the order).
	sqlLockBlock        = `SELECT active, puc_code, globalgap_cert_no, COALESCE(household_user_id, '') FROM orchard_blocks WHERE htx_code = $1 AND code = $2 FOR UPDATE`
	sqlLockBlockOfSpray = `SELECT b.code FROM spray_logs s JOIN orchard_blocks b ON b.htx_code = s.htx_code AND b.code = s.block_code
WHERE s.htx_code = $1 AND s.id = $2::uuid FOR UPDATE OF b`

	productColumns  = `id::text, name, active_ingredient, phi_days, approved`
	sqlListProducts = `SELECT ` + productColumns + ` FROM spray_products WHERE htx_code = $1 ORDER BY name`
	sqlGetProduct   = `SELECT ` + productColumns + ` FROM spray_products WHERE htx_code = $1 AND id = $2::uuid`
	sqlSaveProduct  = `INSERT INTO spray_products (htx_code, name, active_ingredient, phi_days) VALUES ($1, $2, $3, $4)
ON CONFLICT (htx_code, name) DO UPDATE SET active_ingredient = EXCLUDED.active_ingredient, phi_days = EXCLUDED.phi_days
RETURNING ` + productColumns
	sqlLockProductByName = `SELECT ` + productColumns + ` FROM spray_products WHERE htx_code = $1 AND name = $2 FOR UPDATE`
	sqlLockProductByID   = `SELECT ` + productColumns + ` FROM spray_products WHERE htx_code = $1 AND id = $2::uuid FOR UPDATE`
	sqlSetApproval       = `UPDATE spray_products SET approved = $3 WHERE htx_code = $1 AND id = $2::uuid`

	sprayColumns = `s.id::text, s.block_code, to_char(s.sprayed_on, 'YYYY-MM-DD'), s.product_id::text, p.name, s.dose_amount::float8, s.dose_unit, s.tanks,
s.phi_days, to_char(s.phi_until, 'YYYY-MM-DD'), s.recorded_by_sub, s.recorded_by_name, s.voided_at IS NOT NULL`
	sprayFrom      = ` FROM spray_logs s JOIN spray_products p ON p.htx_code = s.htx_code AND p.id = s.product_id`
	sqlListSprays  = `SELECT ` + sprayColumns + sprayFrom + ` WHERE s.htx_code = $1 AND ($2::text = '' OR s.block_code = $2::text) ORDER BY s.sprayed_on DESC, s.created_at DESC LIMIT $3`
	sqlLiveSprays  = `SELECT ` + sprayColumns + sprayFrom + ` WHERE s.htx_code = $1 AND s.block_code = $2 AND s.voided_at IS NULL`
	sqlInsertSpray = `INSERT INTO spray_logs (htx_code, block_code, sprayed_on, product_id, dose_amount, dose_unit, tanks, phi_days, recorded_by_sub, recorded_by_name)
VALUES ($1, $2, $3::date, $4::uuid, $5::float8, $6, $7, $8, $9, $10) RETURNING id::text, to_char(phi_until, 'YYYY-MM-DD')`
	sqlVoidSpray = `UPDATE spray_logs SET voided_at = now(), voided_by_sub = $3, void_reason = $4 WHERE htx_code = $1 AND id = $2::uuid AND voided_at IS NULL`

	lotColumns = `l.lot_code, l.block_code, to_char(l.harvested_on, 'YYYY-MM-DD'), l.quantity_kg, l.puc_code, l.globalgap_cert_no,
COALESCE(to_char(l.phi_clear_from, 'YYYY-MM-DD'), ''), l.phi_breach, COALESCE(l.export_batch_code, ''), l.source, l.recorded_by_sub, l.recorded_by_name,
COALESCE(l.approved_by_sub, '')`
	sqlListLots      = `SELECT ` + lotColumns + ` FROM harvest_lots l WHERE l.htx_code = $1 ORDER BY l.harvested_on DESC, l.lot_code DESC LIMIT $2`
	sqlHarvestWeight = `SELECT sum(quantity_kg)::float8 FROM harvest_lots WHERE htx_code = $1 AND harvested_on >= $2::date AND harvested_on < $3::date`
	sqlBlockLots     = `SELECT ` + lotColumns + ` FROM harvest_lots l WHERE l.htx_code = $1 AND l.block_code = $2 ORDER BY l.lot_code`
	sqlLockLots      = `SELECT lot_code FROM harvest_lots WHERE htx_code = $1 AND block_code = $2 AND lot_code = ANY($3::text[]) ORDER BY lot_code FOR UPDATE`
	sqlSetBreach     = `UPDATE harvest_lots SET phi_breach = $4 WHERE htx_code = $1 AND block_code = $2 AND lot_code = ANY($3::text[])`
	sqlMaxLotNumber  = `SELECT COALESCE(max(substring(lot_code from char_length($2::text) + 1)::int), 0) FROM harvest_lots
WHERE htx_code = $1 AND starts_with(lot_code, $2::text) AND substring(lot_code from char_length($2::text) + 1) ~ '^[0-9]{1,6}$'`
	sqlInsertLot = `INSERT INTO harvest_lots (htx_code, lot_code, block_code, harvested_on, quantity_kg, puc_code, globalgap_cert_no, phi_clear_from, source, recorded_by_sub, recorded_by_name, approved_by_sub)
VALUES ($1, $2, $3, $4::date, $5, $6, $7, NULLIF($8, '')::date, $9, $10, $11, NULLIF($12, ''))`

	batchColumns = `batch_code, market, packhouse_code, status, COALESCE(irradiation_facility, ''), COALESCE(to_char(irradiated_on, 'YYYY-MM-DD'), ''),
COALESCE(irradiation_dose_kgy::float8, 0), COALESCE(irradiation_cert_no, ''), COALESCE(closed_by_sub, '')`
	sqlListBatches = `SELECT ` + batchColumns + ` FROM export_batches WHERE htx_code = $1 ORDER BY batch_code DESC`
	sqlGetBatch    = `SELECT ` + batchColumns + ` FROM export_batches WHERE htx_code = $1 AND batch_code = $2`
	sqlBatchStatus = `SELECT status FROM export_batches WHERE htx_code = $1 AND batch_code = $2`
	sqlLockBatch   = `SELECT status FROM export_batches WHERE htx_code = $1 AND batch_code = $2 FOR UPDATE`
	sqlMaxBatchNo  = `SELECT COALESCE(max(substring(batch_code from char_length($2::text) + 1)::int), 0) FROM export_batches
WHERE htx_code = $1 AND starts_with(batch_code, $2::text) AND substring(batch_code from char_length($2::text) + 1) ~ '^[0-9]{1,6}$'`
	sqlInsertBatch = `INSERT INTO export_batches (htx_code, batch_code, market, packhouse_code, created_by_sub, created_by_name) VALUES ($1, $2, $3, $4, $5, $6)`
	sqlBatchLots   = `SELECT ` + lotColumns + ` FROM harvest_lots l WHERE l.htx_code = $1 AND l.export_batch_code = $2 ORDER BY l.lot_code`
	// Closing locks the lots of the batch too, so a spray that flags one waits for the close and then flags it as a closed lot.
	sqlBatchLotsLock  = `SELECT ` + lotColumns + ` FROM harvest_lots l WHERE l.htx_code = $1 AND l.export_batch_code = $2 ORDER BY l.lot_code FOR UPDATE OF l`
	sqlCountBatchLots = `SELECT count(*) FROM harvest_lots WHERE htx_code = $1 AND export_batch_code = $2`
	sqlLotState       = `SELECT COALESCE(export_batch_code, ''), phi_breach FROM harvest_lots WHERE htx_code = $1 AND lot_code = $2`
	sqlAttachLot      = `UPDATE harvest_lots SET export_batch_code = $2 WHERE htx_code = $1 AND lot_code = $3 AND export_batch_code IS NULL AND NOT phi_breach`
	sqlDetachLot      = `UPDATE harvest_lots SET export_batch_code = NULL WHERE htx_code = $1 AND export_batch_code = $2 AND lot_code = $3`
	sqlSetIrradiation = `UPDATE export_batches SET irradiation_facility = $3, irradiated_on = $4::date, irradiation_dose_kgy = $5::float8, irradiation_cert_no = $6
WHERE htx_code = $1 AND batch_code = $2`
	sqlOverview = `SELECT
  (SELECT count(*) FROM orchard_blocks WHERE htx_code = $1 AND active),
  (SELECT count(*) FROM orchard_blocks b WHERE b.htx_code = $1 AND b.active AND EXISTS
    (SELECT 1 FROM spray_logs s WHERE s.htx_code = b.htx_code AND s.block_code = b.code AND s.voided_at IS NULL AND s.phi_until > $2::date)),
  (SELECT COALESCE(sum(quantity_kg), 0) FROM harvest_lots WHERE htx_code = $1 AND harvested_on > $2::date - 30 AND harvested_on <= $2::date),
  (SELECT count(*) FROM export_batches WHERE htx_code = $1 AND status = 'OPEN')`
	sqlDueTomorrow = `SELECT b.code, to_char(m.until, 'YYYY-MM-DD') FROM orchard_blocks b
JOIN (SELECT block_code, max(phi_until) AS until FROM spray_logs WHERE htx_code = $1 AND voided_at IS NULL GROUP BY block_code) m ON m.block_code = b.code
WHERE b.htx_code = $1 AND b.active AND m.until = $2::date
  AND NOT EXISTS (SELECT 1 FROM harvest_lots l WHERE l.htx_code = b.htx_code AND l.block_code = b.code AND l.harvested_on = $2::date)
ORDER BY b.code LIMIT $3`
	sqlCountBlocks = `SELECT count(*) FROM orchard_blocks WHERE htx_code = $1`
	sqlCloseBatch  = `UPDATE export_batches SET status = 'CLOSED', closed_at = now(), closed_by_sub = $3 WHERE htx_code = $1 AND batch_code = $2 AND status = 'OPEN'`
)

// allSQL lists every statement, for the test that checks them all.
var allSQL = []string{
	sqlListBlocks, sqlGetBlock, sqlSaveBlock, sqlDeactivateBlock, sqlLockBlock, sqlLockBlockOfSpray,
	sqlListProducts, sqlGetProduct, sqlSaveProduct, sqlLockProductByName, sqlLockProductByID, sqlSetApproval,
	sqlListSprays, sqlLiveSprays, sqlInsertSpray, sqlVoidSpray,
	sqlListLots, sqlHarvestWeight, sqlBlockLots, sqlLockLots, sqlSetBreach, sqlMaxLotNumber, sqlInsertLot,
	sqlListBatches, sqlGetBatch, sqlBatchStatus, sqlLockBatch, sqlMaxBatchNo, sqlInsertBatch, sqlBatchLots, sqlBatchLotsLock, sqlCountBatchLots,
	sqlLotState, sqlAttachLot, sqlDetachLot, sqlSetIrradiation, sqlCloseBatch, sqlOverview, sqlDueTomorrow, sqlCountBlocks,
}

// maxCodeAttempts is how often a lot or batch is numbered again after a clash on the unique key.
const maxCodeAttempts = 10

var uuidPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// PgStore is the Store on PostgreSQL, through pgx.
type PgStore struct {
	pool *pgxpool.Pool
}

var _ Store = (*PgStore)(nil)

// NewPgStore connects lazily (the first query opens the first connection) and pins the search path to the app's schema.
func NewPgStore(ctx context.Context, url, schema string) (*PgStore, error) {
	config, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, errors.New("DXOS_APP_DB_URL is not a valid PostgreSQL URL") // the parse error would echo the password
	}
	config.MaxConns = 8 // the app's role is limited to 10 connections
	config.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return nil, errors.New("could not set up the database pool")
	}
	return &PgStore{pool: pool}, nil
}

// Close releases the pool.
func (s *PgStore) Close() { s.pool.Close() }

// inTx runs fn in a transaction: commit when it returns nil, roll back otherwise.
func (s *PgStore) inTx(ctx context.Context, fn func(tx pgx.Tx) error) error {
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }() // a no-op once committed
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func runHook(ctx context.Context, hook TxHook, written TxResult) error {
	if hook == nil {
		return nil
	}
	if err := hook(ctx, written); err != nil {
		return &CoreNotAccepted{Err: err}
	}
	return nil
}

func scanBlock(row pgx.Row) (Block, error) {
	var b Block
	err := row.Scan(&b.Code, &b.Name, &b.HouseholdID, &b.HouseholdUserID, &b.AreaM2, &b.TreeCount, &b.Variety, &b.PUC, &b.GlobalGAP, &b.Active)
	return b, err
}

func (s *PgStore) Blocks(ctx context.Context, htx string) ([]Block, error) {
	rows, err := s.pool.Query(ctx, sqlListBlocks, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Block, error) { return scanBlock(row) })
}

func (s *PgStore) Block(ctx context.Context, htx, code string) (Block, bool, error) {
	b, err := scanBlock(s.pool.QueryRow(ctx, sqlGetBlock, htx, code))
	if errors.Is(err, pgx.ErrNoRows) {
		return Block{}, false, nil
	}
	return b, err == nil, err
}

func (s *PgStore) SaveBlock(ctx context.Context, htx string, b Block) error {
	if err := validateBlock(&b); err != nil {
		return err
	}
	_, err := s.pool.Exec(ctx, sqlSaveBlock, htx, b.Code, b.Name, b.HouseholdID, b.HouseholdUserID, b.AreaM2, b.TreeCount, b.Variety, b.PUC, b.GlobalGAP)
	return err
}

func (s *PgStore) DeactivateBlock(ctx context.Context, htx, code string) error {
	_, err := s.pool.Exec(ctx, sqlDeactivateBlock, htx, code)
	return err
}

func scanProduct(row pgx.Row) (Product, error) {
	var p Product
	err := row.Scan(&p.ID, &p.Name, &p.ActiveIngredient, &p.PhiDays, &p.Approved)
	return p, err
}

func (s *PgStore) Products(ctx context.Context, htx string) ([]Product, error) {
	rows, err := s.pool.Query(ctx, sqlListProducts, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Product, error) { return scanProduct(row) })
}

func validateProduct(p Product) error {
	if n := utf8.RuneCountInString(p.Name); n < 1 || n > 120 {
		return &RuleError{"Tên thuốc từ 1 đến 120 ký tự."}
	}
	if n := utf8.RuneCountInString(p.ActiveIngredient); n < 1 || n > 120 {
		return &RuleError{"Hoạt chất từ 1 đến 120 ký tự."}
	}
	if p.PhiDays < 0 || p.PhiDays > 90 {
		return &RuleError{"Số ngày cách ly từ 0 đến 90."}
	}
	return nil
}

func (s *PgStore) SaveProduct(ctx context.Context, htx string, p Product, hook TxHook) (Product, error) {
	if err := validateProduct(p); err != nil {
		return Product{}, err
	}
	var saved Product
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		var previous *Product
		old, err := scanProduct(tx.QueryRow(ctx, sqlLockProductByName, htx, p.Name))
		switch {
		case err == nil:
			previous = &old
		case !errors.Is(err, pgx.ErrNoRows):
			return err
		}
		if saved, err = scanProduct(tx.QueryRow(ctx, sqlSaveProduct, htx, p.Name, p.ActiveIngredient, p.PhiDays)); err != nil {
			return err
		}
		return runHook(ctx, hook, TxResult{Product: &saved, Previous: previous})
	})
	if err != nil {
		return Product{}, err
	}
	return saved, nil
}

func (s *PgStore) SetApproval(ctx context.Context, htx, id string, approved bool, hook TxHook) error {
	if !uuidPattern.MatchString(id) {
		return &RuleError{"Không tìm thấy thuốc."}
	}
	return s.inTx(ctx, func(tx pgx.Tx) error {
		old, err := scanProduct(tx.QueryRow(ctx, sqlLockProductByID, htx, id))
		if errors.Is(err, pgx.ErrNoRows) {
			return &RuleError{"Không tìm thấy thuốc."}
		}
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, sqlSetApproval, htx, id, approved); err != nil {
			return err
		}
		now := old
		now.Approved = approved
		return runHook(ctx, hook, TxResult{Product: &now, Previous: &old})
	})
}

func scanSpray(row pgx.Row) (Spray, error) {
	var x Spray
	err := row.Scan(&x.ID, &x.BlockCode, &x.SprayedOn, &x.ProductID, &x.ProductName, &x.DoseAmount, &x.DoseUnit, &x.Tanks,
		&x.PhiDays, &x.PhiUntil, &x.RecordedBySub, &x.RecordedByName, &x.Voided)
	return x, err
}

func collectSprays(rows pgx.Rows, err error) ([]Spray, error) {
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Spray, error) { return scanSpray(row) })
}

func (s *PgStore) Sprays(ctx context.Context, htx, blockCode string, limit int) ([]Spray, error) {
	return collectSprays(s.pool.Query(ctx, sqlListSprays, htx, blockCode, limit))
}

func scanLot(row pgx.Row) (HarvestLot, error) {
	var l HarvestLot
	err := row.Scan(&l.Code, &l.BlockCode, &l.HarvestedOn, &l.QuantityKg, &l.PUC, &l.GlobalGAP, &l.PhiClearFrom, &l.PhiBreach,
		&l.ExportBatchCode, &l.Source, &l.RecordedBySub, &l.RecordedByName, &l.ApprovedBySub)
	return l, err
}

func collectLots(rows pgx.Rows, err error) ([]HarvestLot, error) {
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (HarvestLot, error) { return scanLot(row) })
}

func (s *PgStore) Lots(ctx context.Context, htx string, limit int) ([]HarvestLot, error) {
	return collectLots(s.pool.Query(ctx, sqlListLots, htx, limit))
}

// lockBlock takes the row lock of the block and returns its fields; a missing or stopped block is a *RuleError, and a
// block that is not the owner's is a *NotYourBlockError (ownerSub "" means no owner check: the office).
func lockBlock(ctx context.Context, tx pgx.Tx, htx, code, ownerSub string) (puc, gap string, err error) {
	var active bool
	var household string
	err = tx.QueryRow(ctx, sqlLockBlock, htx, code).Scan(&active, &puc, &gap, &household)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", &RuleError{"Không có khối vườn " + code + "."}
	}
	if err != nil {
		return "", "", err
	}
	if ownerSub != "" && household != ownerSub {
		return "", "", &NotYourBlockError{Block: code}
	}
	if !active {
		return "", "", &RuleError{"Khối " + code + " đã ngừng hoạt động."}
	}
	return puc, gap, nil
}

// recomputeBreach sets phi_breach of every lot of the block from the sprays that are not void (the caller holds the block lock).
// newly are the lots that became breached, cleared the lots whose flag was lifted.
func recomputeBreach(ctx context.Context, tx pgx.Tx, htx, block string) (newly, cleared []string, in map[string]LotBatch, err error) {
	sprays, err := collectSprays(tx.Query(ctx, sqlLiveSprays, htx, block))
	if err != nil {
		return nil, nil, nil, err
	}
	lots, err := collectLots(tx.Query(ctx, sqlBlockLots, htx, block))
	if err != nil {
		return nil, nil, nil, err
	}
	now := map[string]bool{}
	for _, code := range breachedLots(sprays, lots) {
		now[code] = true
	}
	for _, l := range lots {
		switch {
		case now[l.Code] && !l.PhiBreach:
			newly = append(newly, l.Code)
		case !now[l.Code] && l.PhiBreach:
			cleared = append(cleared, l.Code)
		}
	}
	// Lock the lots to change in lot_code order first, as CloseBatch does, so the two paths never wait on each other.
	changed := append(append([]string(nil), newly...), cleared...)
	if len(changed) > 0 {
		if _, err := tx.Exec(ctx, sqlLockLots, htx, block, changed); err != nil {
			return nil, nil, nil, err
		}
	}
	for flag, codes := range map[bool][]string{true: newly, false: cleared} {
		if len(codes) > 0 {
			if _, err := tx.Exec(ctx, sqlSetBreach, htx, block, codes, flag); err != nil {
				return nil, nil, nil, err
			}
		}
	}
	// A lot already in an export batch is named with it; the caller tells the office when that batch is closed.
	for _, l := range lots {
		if l.ExportBatchCode == "" || !slices.Contains(newly, l.Code) {
			continue
		}
		var status string
		if err := tx.QueryRow(ctx, sqlBatchStatus, htx, l.ExportBatchCode).Scan(&status); err != nil {
			return nil, nil, nil, err
		}
		if in == nil {
			in = map[string]LotBatch{}
		}
		in[l.Code] = LotBatch{Code: l.ExportBatchCode, Closed: status == "CLOSED"}
	}
	return newly, cleared, in, nil
}

func (s *PgStore) RecordSpray(ctx context.Context, htx string, in SprayInput, today string, hook TxHook) (SprayResult, error) {
	if !inWindow(in.SprayedOn, today, sprayBackDays) {
		return SprayResult{}, &WindowError{"sprayed_on", addDays(today, -sprayBackDays), today}
	}
	if !sprayDoseOK(in.DoseAmount) || (in.DoseUnit != "ML_PER_16L" && in.DoseUnit != "G_PER_16L") || in.Tanks < 1 || in.Tanks > 500 {
		return SprayResult{}, &RuleError{"Liều pha phải lớn hơn 0, đơn vị ml hoặc g trên bình 16 lít, số bình từ 1 đến 500, liều không quá 99999999."}
	}
	if !uuidPattern.MatchString(in.ProductID) {
		return SprayResult{}, &RuleError{"Không tìm thấy thuốc."}
	}
	var result SprayResult
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		if _, _, err := lockBlock(ctx, tx, htx, in.BlockCode, in.OwnerSub); err != nil {
			return err
		}
		product, err := scanProduct(tx.QueryRow(ctx, sqlGetProduct, htx, in.ProductID))
		if errors.Is(err, pgx.ErrNoRows) {
			return &RuleError{"Không tìm thấy thuốc."}
		}
		if err != nil {
			return err
		}
		if !product.Approved {
			return &RuleError{"Thuốc " + product.Name + " chưa được duyệt, không chọn được."}
		}
		x := Spray{BlockCode: in.BlockCode, SprayedOn: in.SprayedOn, ProductID: product.ID, ProductName: product.Name, DoseAmount: in.DoseAmount,
			DoseUnit: in.DoseUnit, Tanks: in.Tanks, PhiDays: product.PhiDays, RecordedBySub: in.RecordedBySub, RecordedByName: in.RecordedByName}
		err = tx.QueryRow(ctx, sqlInsertSpray, htx, x.BlockCode, x.SprayedOn, x.ProductID, x.DoseAmount, x.DoseUnit, x.Tanks, x.PhiDays,
			x.RecordedBySub, x.RecordedByName).Scan(&x.ID, &x.PhiUntil)
		if err != nil {
			return err
		}
		newly, _, in, err := recomputeBreach(ctx, tx, htx, x.BlockCode)
		if err != nil {
			return err
		}
		if err := runHook(ctx, hook, TxResult{Spray: &x, SprayID: x.ID, Breached: newly, BreachedIn: in}); err != nil {
			return err
		}
		result = SprayResult{Spray: x, Breached: newly}
		return nil
	})
	if err != nil {
		return SprayResult{}, err
	}
	return result, nil
}

func (s *PgStore) VoidSpray(ctx context.Context, htx, id, reason, bySub string, hook TxHook) (VoidResult, error) {
	if n := utf8.RuneCountInString(reason); n < 1 || n > 200 {
		return VoidResult{}, &RuleError{"Lý do huỷ từ 1 đến 200 ký tự."}
	}
	if !uuidPattern.MatchString(id) {
		return VoidResult{}, &RuleError{"Không tìm thấy dòng phun."}
	}
	var result VoidResult
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		var block string
		if err := tx.QueryRow(ctx, sqlLockBlockOfSpray, htx, id).Scan(&block); errors.Is(err, pgx.ErrNoRows) {
			return &RuleError{"Không tìm thấy dòng phun."}
		} else if err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, sqlVoidSpray, htx, id, bySub, reason)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return &RuleError{"Dòng phun này đã huỷ."}
		}
		newly, cleared, in, err := recomputeBreach(ctx, tx, htx, block)
		if err != nil {
			return err
		}
		if err := runHook(ctx, hook, TxResult{SprayID: id, Breached: newly, Cleared: cleared, BreachedIn: in}); err != nil {
			return err
		}
		result = VoidResult{Breached: newly, Cleared: cleared}
		return nil
	})
	if err != nil {
		return VoidResult{}, err
	}
	return result, nil
}

func (s *PgStore) RecordLot(ctx context.Context, htx string, in LotInput, today string, hook TxHook) (HarvestLot, error) {
	if !inWindow(in.HarvestedOn, today, harvestBackDays) {
		return HarvestLot{}, &WindowError{"harvested_on", addDays(today, -harvestBackDays), today}
	}
	if in.QuantityKg < 1 || in.QuantityKg > 100000 {
		return HarvestLot{}, &RuleError{"Số kg từ 1 đến 100000."}
	}
	if (in.Source != "form" && in.Source != "message") || (in.Source == "message") != (in.ApprovedBySub != "") {
		return HarvestLot{}, &RuleError{"Nguồn lô thu không hợp lệ: lô từ tin nhắn phải có người duyệt."}
	}
	for attempt := 0; attempt < maxCodeAttempts; attempt++ {
		lot, err := s.tryLot(ctx, htx, in, hook)
		if !isUniqueViolation(err) {
			return lot, err
		}
	}
	return HarvestLot{}, &DuplicateKeyRetry{}
}

// tryLot is one attempt: lock the block, read every live spray of it (whatever the date), apply the gate, number and save the lot.
func (s *PgStore) tryLot(ctx context.Context, htx string, in LotInput, hook TxHook) (HarvestLot, error) {
	var lot HarvestLot
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		puc, gap, err := lockBlock(ctx, tx, htx, in.BlockCode, in.OwnerSub)
		if err != nil {
			return err
		}
		sprays, err := collectSprays(tx.Query(ctx, sqlLiveSprays, htx, in.BlockCode))
		if err != nil {
			return err
		}
		ok, until, product := phiClearOn(sprays, in.HarvestedOn)
		if !ok {
			return &PhiBlockedError{Block: in.BlockCode, Until: until, Product: product}
		}
		prefix := lotCode(in.BlockCode, in.HarvestedOn, 0)
		prefix = prefix[:len(prefix)-1] // "<block>-<YYMMDD>-"
		var max int
		if err := tx.QueryRow(ctx, sqlMaxLotNumber, htx, prefix).Scan(&max); err != nil {
			return err
		}
		lot = HarvestLot{Code: lotCode(in.BlockCode, in.HarvestedOn, max+1), BlockCode: in.BlockCode, HarvestedOn: in.HarvestedOn, QuantityKg: in.QuantityKg,
			PUC: puc, GlobalGAP: gap, PhiClearFrom: until, Source: in.Source, RecordedBySub: in.RecordedBySub, RecordedByName: in.RecordedByName, ApprovedBySub: in.ApprovedBySub}
		if _, err := tx.Exec(ctx, sqlInsertLot, htx, lot.Code, lot.BlockCode, lot.HarvestedOn, lot.QuantityKg, lot.PUC, lot.GlobalGAP, lot.PhiClearFrom,
			lot.Source, lot.RecordedBySub, lot.RecordedByName, lot.ApprovedBySub); err != nil {
			return err
		}
		return runHook(ctx, hook, TxResult{Lot: &lot})
	})
	if err != nil {
		return HarvestLot{}, err
	}
	return lot, nil
}

// PhiClear is the gate without a lock, for the check the agent asks: it never writes, so a race only makes the answer one step old.
func (s *PgStore) PhiClear(ctx context.Context, htx, blockCode, day string) (PhiVerdict, error) {
	b, found, err := s.Block(ctx, htx, blockCode)
	if err != nil || !found {
		return PhiVerdict{}, err
	}
	sprays, err := collectSprays(s.pool.Query(ctx, sqlLiveSprays, htx, blockCode))
	if err != nil {
		return PhiVerdict{}, err
	}
	ok, until, product := phiClearOn(sprays, day)
	return PhiVerdict{Known: true, Active: b.Active, OK: b.Active && ok, Until: until, Product: product}, nil
}

func scanBatch(row pgx.Row) (ExportBatch, error) {
	var b ExportBatch
	var i Irradiation
	err := row.Scan(&b.Code, &b.Market, &b.PackhouseCode, &b.Status, &i.Facility, &i.On, &i.DoseKgy, &i.CertNo, &b.ClosedBySub)
	if i.Facility != "" { // the table keeps the four fields all set or all null
		b.Irradiation = &i
	}
	return b, err
}

func (s *PgStore) Batches(ctx context.Context, htx string) ([]ExportBatch, error) {
	rows, err := s.pool.Query(ctx, sqlListBatches, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (ExportBatch, error) { return scanBatch(row) })
}

func (s *PgStore) Batch(ctx context.Context, htx, code string) (ExportBatch, []HarvestLot, bool, error) {
	b, err := scanBatch(s.pool.QueryRow(ctx, sqlGetBatch, htx, code))
	if errors.Is(err, pgx.ErrNoRows) {
		return ExportBatch{}, nil, false, nil
	}
	if err != nil {
		return ExportBatch{}, nil, false, err
	}
	lots, err := collectLots(s.pool.Query(ctx, sqlBatchLots, htx, code))
	return b, lots, err == nil, err
}

func (s *PgStore) CreateBatch(ctx context.Context, htx string, in BatchInput, today string) (ExportBatch, error) {
	if !exportMarkets[in.Market] {
		return ExportBatch{}, &RuleError{"Thị trường không hợp lệ."}
	}
	if utf8.RuneCountInString(in.PackhouseCode) > 40 {
		return ExportBatch{}, &RuleError{"Mã cơ sở đóng gói tối đa 40 ký tự."}
	}
	if _, err := time.Parse(dateFormat, today); err != nil {
		return ExportBatch{}, errors.New("today is not a date")
	}
	for attempt := 0; attempt < maxCodeAttempts; attempt++ {
		var batch ExportBatch
		err := s.inTx(ctx, func(tx pgx.Tx) error {
			prefix := batchCode(htx, today, 0)
			prefix = prefix[:len(prefix)-1]
			var max int
			if err := tx.QueryRow(ctx, sqlMaxBatchNo, htx, prefix).Scan(&max); err != nil {
				return err
			}
			batch = ExportBatch{Code: batchCode(htx, today, max+1), Market: in.Market, PackhouseCode: in.PackhouseCode, Status: "OPEN"}
			_, err := tx.Exec(ctx, sqlInsertBatch, htx, batch.Code, batch.Market, batch.PackhouseCode, in.CreatedBySub, in.CreatedByName)
			return err
		})
		if !isUniqueViolation(err) {
			return batch, err
		}
	}
	return ExportBatch{}, &DuplicateKeyRetry{}
}

// lockOpenBatch takes the row lock of the batch and refuses one that is missing or closed.
func lockOpenBatch(ctx context.Context, tx pgx.Tx, htx, batch string) error {
	var status string
	err := tx.QueryRow(ctx, sqlLockBatch, htx, batch).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return &RuleError{"Không tìm thấy lô xuất khẩu."}
	}
	if err != nil {
		return err
	}
	if status != "OPEN" {
		return &RuleError{"Lô xuất khẩu đã đóng, không đổi được."}
	}
	return nil
}

func (s *PgStore) AddLot(ctx context.Context, htx, batch, lot string) error {
	return s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockOpenBatch(ctx, tx, htx, batch); err != nil {
			return err
		}
		var count int
		if err := tx.QueryRow(ctx, sqlCountBatchLots, htx, batch).Scan(&count); err != nil {
			return err
		}
		if count >= maxLotsPerBatch {
			return &RuleError{fmt.Sprintf("Một lô xuất khẩu có tối đa %d lô thu hoạch.", maxLotsPerBatch)}
		}
		tag, err := tx.Exec(ctx, sqlAttachLot, htx, batch, lot)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 1 {
			return nil
		}
		var inBatch string
		var breach bool
		switch err := tx.QueryRow(ctx, sqlLotState, htx, lot).Scan(&inBatch, &breach); {
		case errors.Is(err, pgx.ErrNoRows):
			return &RuleError{"Không tìm thấy lô thu hoạch " + lot + "."}
		case err != nil:
			return err
		case inBatch != "":
			return &RuleError{"Lô thu hoạch " + lot + " đã nằm trong lô xuất khẩu " + inBatch + "."}
		default:
			return &RuleError{"Lô thu hoạch " + lot + " vi phạm thời gian cách ly, không đưa vào lô xuất khẩu được."}
		}
	})
}

func (s *PgStore) RemoveLot(ctx context.Context, htx, batch, lot string) error {
	return s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockOpenBatch(ctx, tx, htx, batch); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, sqlDetachLot, htx, batch, lot)
		if err == nil && tag.RowsAffected() == 0 {
			return &RuleError{"Lô thu hoạch " + lot + " không nằm trong lô xuất khẩu này."}
		}
		return err
	})
}

func (s *PgStore) SaveIrradiation(ctx context.Context, htx, batch string, r Irradiation, hook TxHook) error {
	if !irradiationDayOK(r.On) || !irradiationDoseOK(r.DoseKgy) ||
		utf8.RuneCountInString(r.Facility) < 1 || utf8.RuneCountInString(r.Facility) > 120 ||
		utf8.RuneCountInString(r.CertNo) < 1 || utf8.RuneCountInString(r.CertNo) > 60 {
		return &RuleError{"Hồ sơ chiếu xạ cần đủ bốn mục: cơ sở (tối đa 120 ký tự), ngày, liều kGy (lớn hơn 0), số giấy chứng nhận (tối đa 60 ký tự)."}
	}
	return s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockOpenBatch(ctx, tx, htx, batch); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, sqlSetIrradiation, htx, batch, r.Facility, r.On, r.DoseKgy, r.CertNo); err != nil {
			return err
		}
		return runHook(ctx, hook, TxResult{BatchCode: batch, Irradiation: &r})
	})
}

func (s *PgStore) CloseBatch(ctx context.Context, htx, batch, bySub string, hook TxHook) (ExportBatch, []HarvestLot, error) {
	var closed ExportBatch
	var lots []HarvestLot
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockOpenBatch(ctx, tx, htx, batch); err != nil {
			return err
		}
		b, err := scanBatch(tx.QueryRow(ctx, sqlGetBatch, htx, batch))
		if err != nil {
			return err
		}
		if lots, err = collectLots(tx.Query(ctx, sqlBatchLotsLock, htx, batch)); err != nil {
			return err
		}
		if problem := closeProblem(b, lots); problem != "" {
			return &RuleError{problem}
		}
		if _, err := tx.Exec(ctx, sqlCloseBatch, htx, batch, bySub); err != nil {
			return err
		}
		if closed, err = scanBatch(tx.QueryRow(ctx, sqlGetBatch, htx, batch)); err != nil {
			return err
		}
		return runHook(ctx, hook, TxResult{Batch: &closed, Lots: lots})
	})
	if err != nil {
		return ExportBatch{}, nil, err
	}
	return closed, lots, nil
}

func (s *PgStore) Overview(ctx context.Context, htx, today string) (Overview, error) {
	var o Overview
	err := s.pool.QueryRow(ctx, sqlOverview, htx, today).Scan(&o.ActiveBlocks, &o.BlocksInPhi, &o.Kg30Days, &o.OpenBatches)
	return o, err
}

func (s *PgStore) DueTomorrow(ctx context.Context, htx, tomorrow string, limit int) ([]PhiEnding, error) {
	rows, err := s.pool.Query(ctx, sqlDueTomorrow, htx, tomorrow, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (PhiEnding, error) {
		var e PhiEnding
		err := row.Scan(&e.BlockCode, &e.Until)
		return e, err
	})
}

// Seed writes the demo in one transaction, only when the cooperative has no block: a run on another day adds nothing.
func (s *PgStore) Seed(ctx context.Context, htx, today string) (SeedCounts, error) {
	var counts SeedCounts
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		var existing int
		if err := tx.QueryRow(ctx, sqlCountBlocks, htx).Scan(&existing); err != nil {
			return err
		}
		if existing > 0 {
			return nil
		}
		plan := demoPlan()
		ids := map[string]string{}
		for _, p := range plan.Products {
			saved, err := scanProduct(tx.QueryRow(ctx, sqlSaveProduct, htx, p.Name, p.ActiveIngredient, p.PhiDays))
			if err != nil {
				return err
			}
			ids[saved.Name] = saved.ID
		}
		for _, b := range plan.Blocks {
			if _, err := tx.Exec(ctx, sqlSaveBlock, htx, b.Code, b.Name, b.HouseholdID, b.HouseholdUserID, b.AreaM2, b.TreeCount, defaultVariety, b.PUC, b.GlobalGAP); err != nil {
				return err
			}
			counts.Blocks++
		}
		for _, x := range plan.sprays(today) {
			if _, err := tx.Exec(ctx, sqlInsertSpray, htx, x.BlockCode, x.SprayedOn, ids[x.ProductName], x.DoseAmount, x.DoseUnit, x.Tanks, x.PhiDays, x.RecordedBySub, x.RecordedByName); err != nil {
				return err
			}
			counts.Sprays++
		}
		lots := plan.lots(today)
		for _, l := range lots {
			if _, err := tx.Exec(ctx, sqlInsertLot, htx, l.Code, l.BlockCode, l.HarvestedOn, l.QuantityKg, l.PUC, l.GlobalGAP, l.PhiClearFrom, l.Source, l.RecordedBySub, l.RecordedByName, ""); err != nil {
				return err
			}
			counts.Lots++
		}
		code := batchCode(htx, today, 1)
		if _, err := tx.Exec(ctx, sqlInsertBatch, htx, code, "US", "PH-LN01", "seed-demo", "Dữ liệu mẫu"); err != nil {
			return err
		}
		for _, l := range lots {
			if _, err := tx.Exec(ctx, sqlAttachLot, htx, code, l.Code); err != nil {
				return err
			}
		}
		counts.Batches++
		return nil
	})
	if err != nil {
		return SeedCounts{}, err
	}
	return counts, nil
}

func (s *PgStore) HarvestWeight(ctx context.Context, htx string, from, to time.Time) (*float64, error) {
	var kg *float64
	err := s.pool.QueryRow(ctx, sqlHarvestWeight, htx, from.Format(dateFormat), to.Format(dateFormat)).Scan(&kg)
	return kg, err
}
