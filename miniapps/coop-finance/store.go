// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Pool is a cooperative's lending pool and its two caps, in basis points (500 = 5,00 %).
type Pool struct {
	EquityVND     int64
	MaxMemberBP   int
	MaxOverdueBP  int
	UpdatedByName string
}

// Contract is a loan contract with its balances: what was disbursed (confirmed deliveries), what waits for the member's
// confirmation, and what was repaid.
type Contract struct {
	ID            string
	HouseholdID   string
	HouseholdName string
	SeasonCode    string
	LimitVND      int64
	InterestBP    int // per year
	DueOn         time.Time
	CreatedByName string
	ConfirmedVND  int64
	PendingVND    int64
	RepaidVND     int64
	HeldAt        *time.Time // set while the contract is held: no new delivery, no confirmation of a waiting one
	HeldBy        string     // the sub of the approver who held it
}

// Outstanding is the principal still owed: disbursed less repaid.
func (c Contract) Outstanding() int64 { return c.ConfirmedVND - c.RepaidVND }

// Overdue reports whether the contract is past its due day with principal still owed.
func (c Contract) Overdue(today time.Time) bool { return today.After(c.DueOn) && c.Outstanding() > 0 }

// Purchase is one input bought together.
type Purchase struct {
	ID             string
	ItemName       string
	Unit           string
	Status         string // OPEN or AWARDED
	AwardedQuoteID string
	CreatedByName  string
}

// Quote is one supplier's unit price for a purchase.
type Quote struct {
	ID            string
	PurchaseID    string
	SupplierName  string
	UnitPriceVND  int64
	Note          string
	CreatedByName string
}

// Delivery is the input given to a household on credit; it is a disbursement once the member confirmed it.
type Delivery struct {
	ID              string
	PurchaseID      string
	ContractID      string
	Quantity        int64
	UnitPriceVND    int64
	AmountVND       int64
	Status          string // PENDING, CONFIRMED or VOID
	ConfirmedAt     *time.Time
	ConfirmedByName string
	CreatedByName   string
	ItemName        string // of the purchase, filled when listing
	Unit            string
	HouseholdID     string // of the contract, filled when listing
	HouseholdName   string
}

// Repayment is principal paid back on a contract.
type Repayment struct {
	ID             string
	ContractID     string
	AmountVND      int64
	PaidOn         time.Time
	RecordedByName string
	HouseholdName  string // filled when listing
}

var (
	errNoPool            = errors.New("the cooperative has no lending pool yet")
	errDuplicateContract = errors.New("the household already has a contract for this season")
	errNotPending        = errors.New("the delivery is not waiting for confirmation")
	errNoContract        = errors.New("no such contract in the cooperative")
	errNotHeld           = errors.New("the contract is not held")
)

// Store is the plugin's own database. The cooperative always comes from the verified token, never from a form.
type Store interface {
	GetPool(ctx context.Context, htx string) (Pool, bool, error)
	SavePool(ctx context.Context, htx string, p Pool) error

	ListContracts(ctx context.Context, htx string) ([]Contract, error)
	CreateContract(ctx context.Context, htx string, c Contract) (string, error)

	ListPurchases(ctx context.Context, htx string, limit int) ([]Purchase, error)
	GetPurchase(ctx context.Context, htx, id string) (Purchase, []Quote, bool, error)
	CreatePurchase(ctx context.Context, htx string, p Purchase) (string, error)
	AddQuote(ctx context.Context, htx string, q Quote) error
	AwardPurchase(ctx context.Context, htx, id, quoteID string) (bool, error) // OPEN to AWARDED

	ListDeliveries(ctx context.Context, htx string, limit int) ([]Delivery, error)
	// CreateDelivery locks the pool row, loads every contract with its balances, lets check refuse, then saves the
	// delivery: deliveries of one cooperative are checked one after the other. errNoPool when there is no pool.
	CreateDelivery(ctx context.Context, htx string, d Delivery, check func(Pool, []Contract) error) (string, error)
	// ConfirmDelivery is the disbursement: under the same lock, check may refuse, then the delivery becomes CONFIRMED and
	// record runs before the commit (the audit event); when record fails nothing is saved.
	ConfirmDelivery(ctx context.Context, htx, id, by string, at time.Time, check func(Pool, []Contract, Delivery) error, record func(Delivery) error) error
	VoidDelivery(ctx context.Context, htx, id string) (bool, error) // a PENDING delivery only

	// HoldContract holds a contract under the pool lock. A contract that is already held changes nothing and succeeds; else check
	// may refuse, the hold is saved and record runs before the commit. errNoContract when the cooperative has no such contract.
	HoldContract(ctx context.Context, htx, id, by string, at time.Time, check func(Contract) error, record func(Contract) error) error
	// ReleaseContract lifts the hold under the same lock; errNotHeld when there is none. record runs before the commit.
	ReleaseContract(ctx context.Context, htx, id string, record func(Contract) error) error

	// AddRepayment checks the contract's balance under the pool lock, saves the repayment and runs record before commit.
	AddRepayment(ctx context.Context, htx string, r Repayment, check func([]Contract) error, record func(Repayment) error) error
	ListRepayments(ctx context.Context, htx string, limit int) ([]Repayment, error)
}

// The SQL. Every statement is parameterised and $1 is always the cooperative (store_test.go checks it).
const (
	sqlGetPool  = `SELECT equity_pool_vnd, max_member_bp, max_overdue_bp, updated_by_name FROM pool_configs WHERE htx_code = $1`
	sqlLockPool = `SELECT equity_pool_vnd, max_member_bp, max_overdue_bp, updated_by_name FROM pool_configs WHERE htx_code = $1 FOR UPDATE`
	sqlSavePool = `INSERT INTO pool_configs (htx_code, equity_pool_vnd, max_member_bp, max_overdue_bp, updated_by_name) VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (htx_code) DO UPDATE SET equity_pool_vnd = EXCLUDED.equity_pool_vnd, max_member_bp = EXCLUDED.max_member_bp,
max_overdue_bp = EXCLUDED.max_overdue_bp, updated_by_name = EXCLUDED.updated_by_name, updated_at = now()`

	sqlListContracts = `SELECT c.id::text, c.household_id, c.household_name, c.season_code, c.limit_vnd, c.interest_bp_per_year, c.due_on, c.created_by_name,
COALESCE((SELECT sum(d.amount_vnd) FROM deliveries d WHERE d.htx_code = c.htx_code AND d.contract_id = c.id AND d.status = 'CONFIRMED'), 0)::bigint,
COALESCE((SELECT sum(d.amount_vnd) FROM deliveries d WHERE d.htx_code = c.htx_code AND d.contract_id = c.id AND d.status = 'PENDING'), 0)::bigint,
COALESCE((SELECT sum(r.amount_vnd) FROM repayments r WHERE r.htx_code = c.htx_code AND r.contract_id = c.id), 0)::bigint,
c.held_at, COALESCE(c.held_by, '')
FROM loan_contracts c WHERE c.htx_code = $1 ORDER BY c.due_on, c.household_name`
	sqlCreateContract = `INSERT INTO loan_contracts (htx_code, household_id, household_name, season_code, limit_vnd, interest_bp_per_year, due_on, created_by_name)
VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8) RETURNING id::text`

	sqlHoldContract    = `UPDATE loan_contracts SET held_at = $3, held_by = $4 WHERE htx_code = $1 AND id = $2::uuid AND held_at IS NULL`
	sqlReleaseContract = `UPDATE loan_contracts SET held_at = NULL, held_by = NULL WHERE htx_code = $1 AND id = $2::uuid AND held_at IS NOT NULL`

	sqlListPurchases  = `SELECT id::text, item_name, unit, status, COALESCE(awarded_quote_id::text, ''), created_by_name FROM purchases WHERE htx_code = $1 ORDER BY created_at DESC LIMIT $2`
	sqlGetPurchase    = `SELECT id::text, item_name, unit, status, COALESCE(awarded_quote_id::text, ''), created_by_name FROM purchases WHERE htx_code = $1 AND id = $2::uuid`
	sqlPurchaseQuotes = `SELECT id::text, purchase_id::text, supplier_name, unit_price_vnd, note, created_by_name FROM supplier_quotes
WHERE htx_code = $1 AND purchase_id = $2::uuid ORDER BY unit_price_vnd, supplier_name`
	sqlCreatePurchase = `INSERT INTO purchases (htx_code, item_name, unit, created_by_name) VALUES ($1, $2, $3, $4) RETURNING id::text`
	sqlAddQuote       = `INSERT INTO supplier_quotes (htx_code, purchase_id, supplier_name, unit_price_vnd, note, created_by_name) VALUES ($1, $2::uuid, $3, $4, $5, $6)`
	sqlAwardPurchase  = `UPDATE purchases SET status = 'AWARDED', awarded_quote_id = $3::uuid WHERE htx_code = $1 AND id = $2::uuid AND status = 'OPEN'`

	deliveryColumns = `d.id::text, d.purchase_id::text, d.contract_id::text, d.quantity, d.unit_price_vnd, d.amount_vnd, d.status, d.confirmed_at,
d.confirmed_by_name, d.created_by_name, p.item_name, p.unit, c.household_id, c.household_name`
	deliveryFrom = ` FROM deliveries d JOIN purchases p ON p.htx_code = d.htx_code AND p.id = d.purchase_id
JOIN loan_contracts c ON c.htx_code = d.htx_code AND c.id = d.contract_id`
	sqlListDeliveries = `SELECT ` + deliveryColumns + deliveryFrom + ` WHERE d.htx_code = $1 ORDER BY d.created_at DESC LIMIT $2`
	sqlGetDelivery    = `SELECT ` + deliveryColumns + deliveryFrom + ` WHERE d.htx_code = $1 AND d.id = $2::uuid`
	sqlAddDelivery    = `INSERT INTO deliveries (htx_code, purchase_id, contract_id, quantity, unit_price_vnd, amount_vnd, created_by_name)
VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, $7) RETURNING id::text`
	sqlConfirmDelivery = `UPDATE deliveries SET status = 'CONFIRMED', confirmed_at = $3, confirmed_by_name = $4
WHERE htx_code = $1 AND id = $2::uuid AND status = 'PENDING'`
	sqlVoidDelivery = `UPDATE deliveries SET status = 'VOID' WHERE htx_code = $1 AND id = $2::uuid AND status = 'PENDING'`

	sqlAddRepayment   = `INSERT INTO repayments (htx_code, contract_id, amount_vnd, paid_on, recorded_by_name) VALUES ($1, $2::uuid, $3, $4::date, $5) RETURNING id::text`
	sqlListRepayments = `SELECT r.id::text, r.contract_id::text, r.amount_vnd, r.paid_on, r.recorded_by_name, c.household_name FROM repayments r
JOIN loan_contracts c ON c.htx_code = r.htx_code AND c.id = r.contract_id WHERE r.htx_code = $1 ORDER BY r.paid_on DESC, r.created_at DESC LIMIT $2`
)

var allSQL = []string{
	sqlGetPool, sqlLockPool, sqlSavePool, sqlListContracts, sqlCreateContract, sqlListPurchases, sqlGetPurchase, sqlPurchaseQuotes,
	sqlCreatePurchase, sqlAddQuote, sqlAwardPurchase, sqlListDeliveries, sqlGetDelivery, sqlAddDelivery, sqlConfirmDelivery,
	sqlVoidDelivery, sqlAddRepayment, sqlListRepayments, sqlHoldContract, sqlReleaseContract,
}

const dateLayout = "2006-01-02"

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// PgStore is the Store on PostgreSQL.
type PgStore struct{ pool *pgxpool.Pool }

// NewPgStore connects lazily and pins the search path to the app's schema.
func NewPgStore(ctx context.Context, url, schema string) (*PgStore, error) {
	config, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, errors.New("DXOS_APP_DB_URL is not a valid PostgreSQL URL") // the parse error would echo the password
	}
	config.MaxConns = 8
	config.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return nil, errors.New("could not set up the database pool")
	}
	return &PgStore{pool: pool}, nil
}

func (s *PgStore) Close() { s.pool.Close() }

// querier is a pool or a transaction.
type querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func scanPool(row pgx.Row) (Pool, bool, error) {
	var p Pool
	err := row.Scan(&p.EquityVND, &p.MaxMemberBP, &p.MaxOverdueBP, &p.UpdatedByName)
	if errors.Is(err, pgx.ErrNoRows) {
		return Pool{}, false, nil
	}
	return p, err == nil, err
}

func (s *PgStore) GetPool(ctx context.Context, htx string) (Pool, bool, error) {
	return scanPool(s.pool.QueryRow(ctx, sqlGetPool, htx))
}

func (s *PgStore) SavePool(ctx context.Context, htx string, p Pool) error {
	_, err := s.pool.Exec(ctx, sqlSavePool, htx, p.EquityVND, p.MaxMemberBP, p.MaxOverdueBP, p.UpdatedByName)
	return err
}

func listContracts(ctx context.Context, q querier, htx string) ([]Contract, error) {
	rows, err := q.Query(ctx, sqlListContracts, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Contract, error) {
		var c Contract
		err := row.Scan(&c.ID, &c.HouseholdID, &c.HouseholdName, &c.SeasonCode, &c.LimitVND, &c.InterestBP, &c.DueOn, &c.CreatedByName,
			&c.ConfirmedVND, &c.PendingVND, &c.RepaidVND, &c.HeldAt, &c.HeldBy)
		return c, err
	})
}

func (s *PgStore) ListContracts(ctx context.Context, htx string) ([]Contract, error) {
	return listContracts(ctx, s.pool, htx)
}

func (s *PgStore) CreateContract(ctx context.Context, htx string, c Contract) (string, error) {
	var id string
	err := s.pool.QueryRow(ctx, sqlCreateContract, htx, c.HouseholdID, c.HouseholdName, c.SeasonCode, c.LimitVND, c.InterestBP,
		c.DueOn.Format(dateLayout), c.CreatedByName).Scan(&id)
	if isUniqueViolation(err) {
		return "", errDuplicateContract
	}
	return id, err
}

func scanPurchase(row pgx.Row) (Purchase, error) {
	var p Purchase
	err := row.Scan(&p.ID, &p.ItemName, &p.Unit, &p.Status, &p.AwardedQuoteID, &p.CreatedByName)
	return p, err
}

func (s *PgStore) ListPurchases(ctx context.Context, htx string, limit int) ([]Purchase, error) {
	rows, err := s.pool.Query(ctx, sqlListPurchases, htx, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Purchase, error) { return scanPurchase(row) })
}

func (s *PgStore) GetPurchase(ctx context.Context, htx, id string) (Purchase, []Quote, bool, error) {
	p, err := scanPurchase(s.pool.QueryRow(ctx, sqlGetPurchase, htx, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Purchase{}, nil, false, nil
	}
	if err != nil {
		return Purchase{}, nil, false, err
	}
	rows, err := s.pool.Query(ctx, sqlPurchaseQuotes, htx, id)
	if err != nil {
		return Purchase{}, nil, false, err
	}
	quotes, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Quote, error) {
		var q Quote
		err := row.Scan(&q.ID, &q.PurchaseID, &q.SupplierName, &q.UnitPriceVND, &q.Note, &q.CreatedByName)
		return q, err
	})
	return p, quotes, err == nil, err
}

func (s *PgStore) CreatePurchase(ctx context.Context, htx string, p Purchase) (string, error) {
	var id string
	err := s.pool.QueryRow(ctx, sqlCreatePurchase, htx, p.ItemName, p.Unit, p.CreatedByName).Scan(&id)
	return id, err
}

func (s *PgStore) AddQuote(ctx context.Context, htx string, q Quote) error {
	_, err := s.pool.Exec(ctx, sqlAddQuote, htx, q.PurchaseID, q.SupplierName, q.UnitPriceVND, q.Note, q.CreatedByName)
	return err
}

func (s *PgStore) AwardPurchase(ctx context.Context, htx, id, quoteID string) (bool, error) {
	tag, err := s.pool.Exec(ctx, sqlAwardPurchase, htx, id, quoteID)
	return tag.RowsAffected() == 1, err
}

func scanDelivery(row pgx.Row) (Delivery, error) {
	var d Delivery
	err := row.Scan(&d.ID, &d.PurchaseID, &d.ContractID, &d.Quantity, &d.UnitPriceVND, &d.AmountVND, &d.Status, &d.ConfirmedAt,
		&d.ConfirmedByName, &d.CreatedByName, &d.ItemName, &d.Unit, &d.HouseholdID, &d.HouseholdName)
	return d, err
}

func (s *PgStore) ListDeliveries(ctx context.Context, htx string, limit int) ([]Delivery, error) {
	rows, err := s.pool.Query(ctx, sqlListDeliveries, htx, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Delivery, error) { return scanDelivery(row) })
}

// locked opens a transaction, locks the cooperative's pool row and loads the contracts with their balances.
func (s *PgStore) locked(ctx context.Context, htx string) (pgx.Tx, Pool, []Contract, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, Pool{}, nil, err
	}
	pool, found, err := scanPool(tx.QueryRow(ctx, sqlLockPool, htx))
	if err == nil && !found {
		err = errNoPool
	}
	if err != nil {
		_ = tx.Rollback(ctx)
		return nil, Pool{}, nil, err
	}
	contracts, err := listContracts(ctx, tx, htx)
	if err != nil {
		_ = tx.Rollback(ctx)
		return nil, Pool{}, nil, err
	}
	return tx, pool, contracts, nil
}

func (s *PgStore) CreateDelivery(ctx context.Context, htx string, d Delivery, check func(Pool, []Contract) error) (string, error) {
	tx, pool, contracts, err := s.locked(ctx, htx)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := check(pool, contracts); err != nil {
		return "", err
	}
	var id string
	if err := tx.QueryRow(ctx, sqlAddDelivery, htx, d.PurchaseID, d.ContractID, d.Quantity, d.UnitPriceVND, d.AmountVND, d.CreatedByName).Scan(&id); err != nil {
		return "", err
	}
	return id, tx.Commit(ctx)
}

func (s *PgStore) ConfirmDelivery(ctx context.Context, htx, id, by string, at time.Time, check func(Pool, []Contract, Delivery) error, record func(Delivery) error) error {
	tx, pool, contracts, err := s.locked(ctx, htx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	d, err := scanDelivery(tx.QueryRow(ctx, sqlGetDelivery, htx, id))
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && d.Status != "PENDING") {
		return errNotPending
	}
	if err != nil {
		return err
	}
	if err := check(pool, contracts, d); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, sqlConfirmDelivery, htx, id, at, by); err != nil {
		return err
	}
	d.Status, d.ConfirmedAt, d.ConfirmedByName = "CONFIRMED", &at, by
	if err := record(d); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *PgStore) VoidDelivery(ctx context.Context, htx, id string) (bool, error) {
	tag, err := s.pool.Exec(ctx, sqlVoidDelivery, htx, id)
	return tag.RowsAffected() == 1, err
}

func (s *PgStore) HoldContract(ctx context.Context, htx, id, by string, at time.Time, check func(Contract) error, record func(Contract) error) error {
	tx, _, contracts, err := s.locked(ctx, htx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	c, found := findContract(contracts, id)
	if !found {
		return errNoContract
	}
	if c.HeldAt != nil {
		return nil // already held: running the action twice gives one hold
	}
	if err := check(c); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, sqlHoldContract, htx, id, at, by); err != nil {
		return err
	}
	c.HeldAt, c.HeldBy = &at, by
	if err := record(c); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *PgStore) ReleaseContract(ctx context.Context, htx, id string, record func(Contract) error) error {
	tx, _, contracts, err := s.locked(ctx, htx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	c, found := findContract(contracts, id)
	switch {
	case !found:
		return errNoContract
	case c.HeldAt == nil:
		return errNotHeld
	}
	if _, err := tx.Exec(ctx, sqlReleaseContract, htx, id); err != nil {
		return err
	}
	if err := record(c); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *PgStore) AddRepayment(ctx context.Context, htx string, r Repayment, check func([]Contract) error, record func(Repayment) error) error {
	tx, _, contracts, err := s.locked(ctx, htx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := check(contracts); err != nil {
		return err
	}
	if err := tx.QueryRow(ctx, sqlAddRepayment, htx, r.ContractID, r.AmountVND, r.PaidOn.Format(dateLayout), r.RecordedByName).Scan(&r.ID); err != nil {
		return err
	}
	if err := record(r); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *PgStore) ListRepayments(ctx context.Context, htx string, limit int) ([]Repayment, error) {
	rows, err := s.pool.Query(ctx, sqlListRepayments, htx, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Repayment, error) {
		var r Repayment
		err := row.Scan(&r.ID, &r.ContractID, &r.AmountVND, &r.PaidOn, &r.RecordedByName, &r.HouseholdName)
		return r, err
	})
}
