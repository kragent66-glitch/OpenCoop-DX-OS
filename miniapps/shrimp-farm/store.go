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

// Pond is one pond of a cooperative. Its code is also the asset code in the core.
type Pond struct {
	Code   string
	Name   string
	AreaM2 int
	Active bool
}

// Feeding is one line of the feeding log. A line that corrects another names it in CorrectsID.
type Feeding struct {
	ID             string
	PondCode       string
	FedOn          time.Time // a calendar date: only year, month and day count
	Feed           string
	AmountKg       float64
	RecordedBySub  string
	RecordedByName string
	CreatedAt      time.Time
	CorrectsID     string
	Note           string
	Corrected      bool // another line corrects this one
}

// Harvest is one harvest lot.
type Harvest struct {
	LotCode     string
	PondCode    string
	HarvestedOn time.Time // a calendar date
	WeightKg    float64
	SizePerKg   int // shrimp per kilogram: the smaller the number, the bigger the shrimp
	CreatedAt   time.Time
}

// Store is the plugin's own database. Every method takes the cooperative as its first argument after the context;
// it always comes from the verified token or the agent claim, never from a form or a URL.
type Store interface {
	ListPonds(ctx context.Context, htx string) ([]Pond, error)
	GetPond(ctx context.Context, htx, code string) (Pond, bool, error)
	SavePond(ctx context.Context, htx string, pond Pond) error // creates, updates, or brings back a stopped pond
	DeactivatePond(ctx context.Context, htx, code string) error

	ListFeedings(ctx context.Context, htx, pondCode string, limit int) ([]Feeding, error) // pondCode "" means every pond
	GetFeeding(ctx context.Context, htx, id string) (Feeding, bool, error)
	AddFeeding(ctx context.Context, htx string, feeding Feeding) error
	UpdateFeeding(ctx context.Context, htx string, feeding Feeding) (bool, error) // false when the line does not exist
	LotFeedings(ctx context.Context, htx, pondCode string, from, to time.Time) ([]Feeding, error)

	ListHarvests(ctx context.Context, htx string, limit int) ([]Harvest, error)
	GetHarvest(ctx context.Context, htx, lotCode string) (Harvest, bool, error)
	// CreateHarvest numbers and saves the lot, and calls record with it before the save is final: when record fails
	// nothing is saved and its error comes back unchanged.
	CreateHarvest(ctx context.Context, htx string, harvest Harvest, record func(Harvest) error) (Harvest, error)
	HarvestTotals(ctx context.Context, htx string, from, to time.Time) (lots int, weightKg float64, err error)
	HasData(ctx context.Context, htx string) (bool, error)
}

// The SQL of the plugin. Every statement is parameterised, and $1 is always the cooperative (store_test.go checks it).
const (
	sqlListPonds      = `SELECT code, name, area_m2, active FROM ponds WHERE htx_code = $1 ORDER BY code`
	sqlGetPond        = `SELECT code, name, area_m2, active FROM ponds WHERE htx_code = $1 AND code = $2`
	sqlDeactivatePond = `UPDATE ponds SET active = false WHERE htx_code = $1 AND code = $2`
	sqlSavePond       = `INSERT INTO ponds (htx_code, code, name, area_m2, active) VALUES ($1, $2, $3, $4, true)
ON CONFLICT (htx_code, code) DO UPDATE SET name = EXCLUDED.name, area_m2 = EXCLUDED.area_m2, active = true`

	feedingColumns = `f.id::text, f.pond_code, f.fed_on, f.feed_type, f.amount_kg, f.recorded_by_sub, f.recorded_by_name, f.created_at,
COALESCE(f.corrects_id::text, ''), f.note,
EXISTS (SELECT 1 FROM feedings c WHERE c.htx_code = f.htx_code AND c.corrects_id = f.id)`

	sqlListFeedings = `SELECT ` + feedingColumns + ` FROM feedings f
WHERE f.htx_code = $1 AND ($2::text = '' OR f.pond_code = $2)
ORDER BY f.fed_on DESC, f.created_at DESC LIMIT $3`
	sqlGetFeeding = `SELECT ` + feedingColumns + ` FROM feedings f WHERE f.htx_code = $1 AND f.id = $2::uuid`
	sqlAddFeeding = `INSERT INTO feedings (htx_code, pond_code, fed_on, feed_type, amount_kg, recorded_by_sub, recorded_by_name, created_at, corrects_id, note)
VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, NULLIF($9, '')::uuid, $10)`
	sqlUpdateFeeding = `UPDATE feedings SET fed_on = $3::date, feed_type = $4, amount_kg = $5, note = $6 WHERE htx_code = $1 AND id = $2::uuid`
	// The trace page lists what was fed, not who wrote it: only these three columns leave the table, and a line that
	// another line corrects is left out so the amount is not counted twice.
	sqlLotFeedings = `SELECT f.fed_on, f.feed_type, f.amount_kg FROM feedings f
WHERE f.htx_code = $1 AND f.pond_code = $2 AND f.fed_on >= $3::date AND f.fed_on <= $4::date
AND NOT EXISTS (SELECT 1 FROM feedings c WHERE c.htx_code = f.htx_code AND c.corrects_id = f.id)
ORDER BY f.fed_on, f.created_at`

	harvestColumns    = `lot_code, pond_code, harvested_on, weight_kg, size_per_kg, created_at`
	sqlListHarvests   = `SELECT ` + harvestColumns + ` FROM harvests WHERE htx_code = $1 ORDER BY harvested_on DESC, lot_code DESC LIMIT $2`
	sqlGetHarvest     = `SELECT ` + harvestColumns + ` FROM harvests WHERE htx_code = $1 AND lot_code = $2`
	sqlCountLotsOfDay = `SELECT count(*) FROM harvests WHERE htx_code = $1 AND harvested_on = $2::date`
	sqlInsertHarvest  = `INSERT INTO harvests (htx_code, lot_code, pond_code, harvested_on, weight_kg, size_per_kg)
VALUES ($1, $2, $3, $4::date, $5, $6) RETURNING created_at`
	sqlHarvestTotals = `SELECT count(*), COALESCE(sum(weight_kg), 0) FROM harvests WHERE htx_code = $1 AND harvested_on >= $2::date AND harvested_on < $3::date`
	sqlHasData       = `SELECT EXISTS (SELECT 1 FROM feedings WHERE htx_code = $1) OR EXISTS (SELECT 1 FROM harvests WHERE htx_code = $1)`
)

// allSQL lists every statement, for the test that checks them all.
var allSQL = []string{
	sqlListPonds, sqlGetPond, sqlDeactivatePond, sqlSavePond, sqlListFeedings, sqlGetFeeding, sqlAddFeeding, sqlUpdateFeeding,
	sqlLotFeedings, sqlListHarvests, sqlGetHarvest, sqlCountLotsOfDay, sqlInsertHarvest, sqlHarvestTotals, sqlHasData,
}

const dateLayout = "2006-01-02"

// errAlreadyCorrected: a line can be corrected once (a unique index on corrects_id).
var errAlreadyCorrected = errors.New("the feeding line is already corrected")

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// maxLotAttempts is how often CreateHarvest starts again when two lots of one day race for the same number.
const maxLotAttempts = 5

// PgStore is the Store on PostgreSQL, through pgx.
type PgStore struct {
	pool *pgxpool.Pool
}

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

func (s *PgStore) ListPonds(ctx context.Context, htx string) ([]Pond, error) {
	rows, err := s.pool.Query(ctx, sqlListPonds, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Pond, error) {
		var p Pond
		err := row.Scan(&p.Code, &p.Name, &p.AreaM2, &p.Active)
		return p, err
	})
}

func (s *PgStore) GetPond(ctx context.Context, htx, code string) (Pond, bool, error) {
	var p Pond
	err := s.pool.QueryRow(ctx, sqlGetPond, htx, code).Scan(&p.Code, &p.Name, &p.AreaM2, &p.Active)
	if errors.Is(err, pgx.ErrNoRows) {
		return Pond{}, false, nil
	}
	return p, err == nil, err
}

func (s *PgStore) SavePond(ctx context.Context, htx string, p Pond) error {
	_, err := s.pool.Exec(ctx, sqlSavePond, htx, p.Code, p.Name, p.AreaM2)
	return err
}

func (s *PgStore) DeactivatePond(ctx context.Context, htx, code string) error {
	_, err := s.pool.Exec(ctx, sqlDeactivatePond, htx, code)
	return err
}

func scanFeeding(row pgx.Row) (Feeding, error) {
	var f Feeding
	err := row.Scan(&f.ID, &f.PondCode, &f.FedOn, &f.Feed, &f.AmountKg, &f.RecordedBySub, &f.RecordedByName, &f.CreatedAt, &f.CorrectsID, &f.Note, &f.Corrected)
	return f, err
}

func (s *PgStore) ListFeedings(ctx context.Context, htx, pondCode string, limit int) ([]Feeding, error) {
	rows, err := s.pool.Query(ctx, sqlListFeedings, htx, pondCode, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Feeding, error) { return scanFeeding(row) })
}

func (s *PgStore) GetFeeding(ctx context.Context, htx, id string) (Feeding, bool, error) {
	f, err := scanFeeding(s.pool.QueryRow(ctx, sqlGetFeeding, htx, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Feeding{}, false, nil
	}
	return f, err == nil, err
}

func (s *PgStore) AddFeeding(ctx context.Context, htx string, f Feeding) error {
	_, err := s.pool.Exec(ctx, sqlAddFeeding, htx, f.PondCode, f.FedOn.Format(dateLayout), f.Feed, f.AmountKg, f.RecordedBySub, f.RecordedByName, f.CreatedAt, f.CorrectsID, f.Note)
	if isUniqueViolation(err) {
		return errAlreadyCorrected
	}
	return err
}

func (s *PgStore) UpdateFeeding(ctx context.Context, htx string, f Feeding) (bool, error) {
	tag, err := s.pool.Exec(ctx, sqlUpdateFeeding, htx, f.ID, f.FedOn.Format(dateLayout), f.Feed, f.AmountKg, f.Note)
	return tag.RowsAffected() == 1, err
}

func (s *PgStore) LotFeedings(ctx context.Context, htx, pondCode string, from, to time.Time) ([]Feeding, error) {
	rows, err := s.pool.Query(ctx, sqlLotFeedings, htx, pondCode, from.Format(dateLayout), to.Format(dateLayout))
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Feeding, error) {
		var f Feeding
		err := row.Scan(&f.FedOn, &f.Feed, &f.AmountKg)
		return f, err
	})
}

func scanHarvest(row pgx.Row) (Harvest, error) {
	var h Harvest
	err := row.Scan(&h.LotCode, &h.PondCode, &h.HarvestedOn, &h.WeightKg, &h.SizePerKg, &h.CreatedAt)
	return h, err
}

func (s *PgStore) ListHarvests(ctx context.Context, htx string, limit int) ([]Harvest, error) {
	rows, err := s.pool.Query(ctx, sqlListHarvests, htx, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Harvest, error) { return scanHarvest(row) })
}

func (s *PgStore) GetHarvest(ctx context.Context, htx, lotCode string) (Harvest, bool, error) {
	h, err := scanHarvest(s.pool.QueryRow(ctx, sqlGetHarvest, htx, lotCode))
	if errors.Is(err, pgx.ErrNoRows) {
		return Harvest{}, false, nil
	}
	return h, err == nil, err
}

// CreateHarvest numbers the lot by counting the cooperative's lots of that day, inserts it, and calls record inside the
// same transaction: the lot is committed only when record succeeded. Two lots created at the same moment can pick the
// same number; the unique key (htx_code, lot_code) refuses the second, which then starts again and counts again.
func (s *PgStore) CreateHarvest(ctx context.Context, htx string, h Harvest, record func(Harvest) error) (Harvest, error) {
	for attempt := 0; attempt < maxLotAttempts; attempt++ {
		saved, taken, err := s.tryHarvest(ctx, htx, h, record)
		if !taken {
			return saved, err
		}
	}
	return Harvest{}, errors.New("could not number the lot, try again")
}

// tryHarvest is one attempt; taken is true when the number was already used.
func (s *PgStore) tryHarvest(ctx context.Context, htx string, h Harvest, record func(Harvest) error) (saved Harvest, taken bool, err error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Harvest{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }() // a no-op once committed
	day := h.HarvestedOn.Format(dateLayout)
	var count int
	if err := tx.QueryRow(ctx, sqlCountLotsOfDay, htx, day).Scan(&count); err != nil {
		return Harvest{}, false, err
	}
	h.LotCode = LotCode(htx, h.HarvestedOn, count+1)
	err = tx.QueryRow(ctx, sqlInsertHarvest, htx, h.LotCode, h.PondCode, day, h.WeightKg, h.SizePerKg).Scan(&h.CreatedAt)
	if isUniqueViolation(err) {
		return Harvest{}, true, nil
	}
	if err != nil {
		return Harvest{}, false, err
	}
	if err := record(h); err != nil {
		return Harvest{}, false, err
	}
	return h, false, tx.Commit(ctx)
}

func (s *PgStore) HarvestTotals(ctx context.Context, htx string, from, to time.Time) (int, float64, error) {
	var lots int
	var weight float64
	err := s.pool.QueryRow(ctx, sqlHarvestTotals, htx, from.Format(dateLayout), to.Format(dateLayout)).Scan(&lots, &weight)
	return lots, weight, err
}

func (s *PgStore) HasData(ctx context.Context, htx string) (bool, error) {
	var has bool
	err := s.pool.QueryRow(ctx, sqlHasData, htx).Scan(&has)
	return has, err
}
