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

// Farming modes of a pond (spec 2026-11-30, Q0): intensive, or improved extensive with extra stockings.
const (
	ModeIntensive = "THAM_CANH"
	ModeExtensive = "QCCT"
)

// Pond is one pond of a cooperative. Its code is also the asset code in the core.
type Pond struct {
	Code            string
	Name            string
	AreaM2          int
	Active          bool
	HouseholdID     string // core.households.id, "" when no household is set
	CanalCode       string // the canal route the pond takes water from, "" when none is set
	FarmingMode     string // ModeIntensive or ModeExtensive
	RegNo           string // the aquaculture registration number, "" when none
	VietGAP         bool
	DiseaseLock     bool       // set by the disease reports of a later version; read only here
	WithdrawalUntil *time.Time // the last day of a drug withdrawal period; nil when none. Set by the drug log of a later version
}

// Water intake states of a canal route.
const (
	IntakeOpen     = "OPEN"
	IntakeAdvisory = "ADVISORY"
	IntakeBlocked  = "BLOCKED_DISEASE"
)

// CanalRoute is one canal that feeds water to ponds.
type CanalRoute struct {
	Code         string
	Name         string
	TideZone     string
	IntakeStatus string // IntakeOpen, IntakeAdvisory or IntakeBlocked
}

// Stocking plan states.
const (
	PlanPlanned   = "PLANNED"
	PlanCancelled = "CANCELLED"
)

// CropPlan is one stocking of one pond: its season, the days it takes water and the day the seed goes in.
type CropPlan struct {
	ID            string
	PondCode      string
	SeasonCode    string
	IntakeFrom    time.Time // calendar dates
	IntakeTo      time.Time
	StockOn       time.Time
	SeedQuantity  int // post-larvae
	Note          string
	Status        string
	CreatedBySub  string
	CreatedByName string
	CanalCode     string // of the pond, filled when listing
	FarmingMode   string // of the pond, filled when listing
}

// SeasonDemand is the planned seed of one season, for the joint purchase.
type SeasonDemand struct {
	SeasonCode   string
	Ponds        int
	SeedQuantity int64
	FirstStockOn time.Time
}

// PlanClash is the plan that already takes water from the same canal on overlapping days.
type PlanClash struct {
	PondCode   string
	IntakeFrom time.Time
	IntakeTo   time.Time
}

// Hatchery is a seed supplier; only an approved one can be chosen for a new batch.
type Hatchery struct {
	Code      string
	Name      string
	Address   string
	LicenseNo string
	Approved  bool
}

// QuarantineCert is a quarantine certificate whose file is kept in the core's file store under FileKey.
type QuarantineCert struct {
	ID             string
	HatcheryCode   string
	CertNo         string
	IssuedOn       time.Time // a calendar date
	FileKey        string
	Filename       string
	UploadedBySub  string
	UploadedByName string
	CreatedAt      time.Time
}

// SeedBatch is one stocking of seed into a pond.
type SeedBatch struct {
	ID            string
	PondCode      string
	PlanID        string // "" when the batch belongs to no plan
	HatcheryCode  string
	CertID        string
	CertNo        string // of the certificate, filled when listing
	StockedOn     time.Time
	PostCount     int
	SeedSize      string
	SPFVerified   bool
	SurvivalPct   *float64 // nil until the end of the season
	CreatedBySub  string
	CreatedByName string
}

// HatcheryScore sums the batches of one hatchery: how many, and the mean survival of those that have one.
type HatcheryScore struct {
	Code        string
	Batches     int
	Scored      int
	AvgSurvival *float64
}

// errNoCanal: the pond has no canal route, so its water intake cannot be checked against the other ponds.
var errNoCanal = errors.New("the pond has no canal route")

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

	ListCanals(ctx context.Context, htx string) ([]CanalRoute, error)
	GetCanal(ctx context.Context, htx, code string) (CanalRoute, bool, error)
	SaveCanal(ctx context.Context, htx string, canal CanalRoute) error // creates or updates

	ListPlans(ctx context.Context, htx, seasonCode string, limit int) ([]CropPlan, error) // seasonCode "" means every season
	// CreatePlan saves a PLANNED plan unless another PLANNED plan on the pond's canal route takes water on an
	// overlapping day: then nothing is saved and the clash comes back. errNoCanal when the pond has no canal route.
	CreatePlan(ctx context.Context, htx string, plan CropPlan) (id string, clash *PlanClash, err error)
	CancelPlan(ctx context.Context, htx, id string) (bool, error) // false when there is no PLANNED plan with that id
	// OpenPlans counts the pond's PLANNED plans whose water intake ends on or after the given day.
	OpenPlans(ctx context.Context, htx, pondCode string, from time.Time) (int, error)
	SeasonDemands(ctx context.Context, htx string) ([]SeasonDemand, error)

	ListHatcheries(ctx context.Context, htx string) ([]Hatchery, error)
	GetHatchery(ctx context.Context, htx, code string) (Hatchery, bool, error)
	SaveHatchery(ctx context.Context, htx string, h Hatchery) error // creates or updates
	HatcheryScores(ctx context.Context, htx string) ([]HatcheryScore, error)

	AddCert(ctx context.Context, htx string, cert QuarantineCert) (string, error)
	ListCerts(ctx context.Context, htx string, limit int) ([]QuarantineCert, error)
	GetCert(ctx context.Context, htx, id string) (QuarantineCert, bool, error)

	CreateSeedBatch(ctx context.Context, htx string, batch SeedBatch) (string, error)
	ListSeedBatches(ctx context.Context, htx string, limit int) ([]SeedBatch, error)
	SetSurvival(ctx context.Context, htx, id string, pct float64) (bool, error) // false when there is no such batch
}

// The SQL of the plugin. Every statement is parameterised, and $1 is always the cooperative (store_test.go checks it).
const (
	pondColumns = `code, name, area_m2, active, COALESCE(household_id, ''), COALESCE(canal_route_code, ''), farming_mode,
aquaculture_reg_no, vietgap_certified, disease_lock, withdrawal_until`
	sqlListPonds      = `SELECT ` + pondColumns + ` FROM ponds WHERE htx_code = $1 ORDER BY code`
	sqlGetPond        = `SELECT ` + pondColumns + ` FROM ponds WHERE htx_code = $1 AND code = $2`
	sqlDeactivatePond = `UPDATE ponds SET active = false WHERE htx_code = $1 AND code = $2`
	// disease_lock and withdrawal_until are never written from the pond form.
	sqlSavePond = `INSERT INTO ponds (htx_code, code, name, area_m2, active, household_id, canal_route_code, farming_mode, aquaculture_reg_no, vietgap_certified)
VALUES ($1, $2, $3, $4, true, NULLIF($5, ''), NULLIF($6, ''), $7, $8, $9)
ON CONFLICT (htx_code, code) DO UPDATE SET name = EXCLUDED.name, area_m2 = EXCLUDED.area_m2, active = true,
household_id = EXCLUDED.household_id, canal_route_code = EXCLUDED.canal_route_code, farming_mode = EXCLUDED.farming_mode,
aquaculture_reg_no = EXCLUDED.aquaculture_reg_no, vietgap_certified = EXCLUDED.vietgap_certified`

	canalColumns  = `code, name, tide_zone, water_intake_status`
	sqlListCanals = `SELECT ` + canalColumns + ` FROM canal_routes WHERE htx_code = $1 ORDER BY code`
	sqlGetCanal   = `SELECT ` + canalColumns + ` FROM canal_routes WHERE htx_code = $1 AND code = $2`
	sqlSaveCanal  = `INSERT INTO canal_routes (htx_code, code, name, tide_zone, water_intake_status) VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (htx_code, code) DO UPDATE SET name = EXCLUDED.name, tide_zone = EXCLUDED.tide_zone, water_intake_status = EXCLUDED.water_intake_status`

	planColumns = `pl.id::text, pl.pond_code, pl.season_code, pl.intake_from, pl.intake_to, pl.stock_on, pl.seed_quantity, pl.note,
pl.status, pl.created_by_sub, pl.created_by_name, COALESCE(p.canal_route_code, ''), p.farming_mode`
	sqlListPlans = `SELECT ` + planColumns + ` FROM crop_plans pl JOIN ponds p ON p.htx_code = pl.htx_code AND p.code = pl.pond_code
WHERE pl.htx_code = $1 AND ($2::text = '' OR pl.season_code = $2)
ORDER BY pl.intake_from DESC, pl.pond_code LIMIT $3`
	// Locks the row of the pond's canal route for the rest of the transaction: every plan on one canal is checked and
	// saved one after the other. No row means the pond does not exist or has no canal route.
	sqlLockCanalOfPond = `SELECT c.code FROM ponds p JOIN canal_routes c ON c.htx_code = p.htx_code AND c.code = p.canal_route_code
WHERE p.htx_code = $1 AND p.code = $2 FOR UPDATE OF c`
	// Two windows overlap when each starts on or before the other ends (both ends count).
	sqlPlanClash = `SELECT pl.pond_code, pl.intake_from, pl.intake_to FROM crop_plans pl
JOIN ponds p ON p.htx_code = pl.htx_code AND p.code = pl.pond_code
WHERE pl.htx_code = $1 AND p.canal_route_code = $2 AND pl.status = 'PLANNED'
AND pl.intake_from <= $4::date AND $3::date <= pl.intake_to
ORDER BY pl.intake_from, pl.pond_code LIMIT 1`
	sqlInsertPlan = `INSERT INTO crop_plans (htx_code, pond_code, season_code, intake_from, intake_to, stock_on, seed_quantity, note, created_by_sub, created_by_name)
VALUES ($1, $2, $3, $4::date, $5::date, $6::date, $7, $8, $9, $10) RETURNING id::text`
	sqlCancelPlan     = `UPDATE crop_plans SET status = 'CANCELLED' WHERE htx_code = $1 AND id = $2::uuid AND status = 'PLANNED'`
	sqlOpenPlans      = `SELECT count(*) FROM crop_plans WHERE htx_code = $1 AND pond_code = $2 AND status = 'PLANNED' AND intake_to >= $3::date`
	hatcheryColumns   = `code, name, address, license_no, approved`
	sqlListHatcheries = `SELECT ` + hatcheryColumns + ` FROM hatcheries WHERE htx_code = $1 ORDER BY code`
	sqlGetHatchery    = `SELECT ` + hatcheryColumns + ` FROM hatcheries WHERE htx_code = $1 AND code = $2`
	sqlSaveHatchery   = `INSERT INTO hatcheries (htx_code, code, name, address, license_no, approved) VALUES ($1, $2, $3, $4, $5, $6)
ON CONFLICT (htx_code, code) DO UPDATE SET name = EXCLUDED.name, address = EXCLUDED.address, license_no = EXCLUDED.license_no, approved = EXCLUDED.approved`
	sqlHatcheryScores = `SELECT hatchery_code, count(*), count(survival_pct), avg(survival_pct)::float8 FROM seed_batches
WHERE htx_code = $1 GROUP BY hatchery_code ORDER BY hatchery_code`

	certColumns = `id::text, hatchery_code, cert_no, issued_on, file_key, filename, uploaded_by_sub, uploaded_by_name, created_at`
	sqlAddCert  = `INSERT INTO quarantine_certs (htx_code, hatchery_code, cert_no, issued_on, file_key, filename, uploaded_by_sub, uploaded_by_name)
VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8) RETURNING id::text`
	sqlListCerts = `SELECT ` + certColumns + ` FROM quarantine_certs WHERE htx_code = $1 ORDER BY created_at DESC LIMIT $2`
	sqlGetCert   = `SELECT ` + certColumns + ` FROM quarantine_certs WHERE htx_code = $1 AND id = $2::uuid`

	sqlCreateSeedBatch = `INSERT INTO seed_batches (htx_code, pond_code, plan_id, hatchery_code, cert_id, stocked_on, post_count, seed_size, spf_verified, created_by_sub, created_by_name)
VALUES ($1, $2, NULLIF($3, '')::uuid, $4, $5::uuid, $6::date, $7, $8, $9, $10, $11) RETURNING id::text`
	sqlListSeedBatches = `SELECT b.id::text, b.pond_code, COALESCE(b.plan_id::text, ''), b.hatchery_code, b.cert_id::text, c.cert_no, b.stocked_on,
b.post_count, b.seed_size, b.spf_verified, b.survival_pct::float8, b.created_by_sub, b.created_by_name
FROM seed_batches b JOIN quarantine_certs c ON c.htx_code = b.htx_code AND c.id = b.cert_id
WHERE b.htx_code = $1 ORDER BY b.stocked_on DESC, b.created_at DESC LIMIT $2`
	sqlSetSurvival = `UPDATE seed_batches SET survival_pct = $3 WHERE htx_code = $1 AND id = $2::uuid`

	sqlSeasonDemands = `SELECT season_code, count(DISTINCT pond_code), sum(seed_quantity)::bigint, min(stock_on) FROM crop_plans
WHERE htx_code = $1 AND status = 'PLANNED' GROUP BY season_code ORDER BY min(stock_on) DESC LIMIT 20`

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
	sqlListCanals, sqlGetCanal, sqlSaveCanal, sqlListPlans, sqlLockCanalOfPond, sqlPlanClash, sqlInsertPlan, sqlCancelPlan,
	sqlOpenPlans, sqlSeasonDemands,
	sqlListHatcheries, sqlGetHatchery, sqlSaveHatchery, sqlHatcheryScores, sqlAddCert, sqlListCerts, sqlGetCert,
	sqlCreateSeedBatch, sqlListSeedBatches, sqlSetSurvival,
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

func scanPond(row pgx.Row) (Pond, error) {
	var p Pond
	err := row.Scan(&p.Code, &p.Name, &p.AreaM2, &p.Active, &p.HouseholdID, &p.CanalCode, &p.FarmingMode, &p.RegNo, &p.VietGAP,
		&p.DiseaseLock, &p.WithdrawalUntil)
	return p, err
}

func (s *PgStore) ListPonds(ctx context.Context, htx string) ([]Pond, error) {
	rows, err := s.pool.Query(ctx, sqlListPonds, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Pond, error) { return scanPond(row) })
}

func (s *PgStore) GetPond(ctx context.Context, htx, code string) (Pond, bool, error) {
	p, err := scanPond(s.pool.QueryRow(ctx, sqlGetPond, htx, code))
	if errors.Is(err, pgx.ErrNoRows) {
		return Pond{}, false, nil
	}
	return p, err == nil, err
}

func (s *PgStore) SavePond(ctx context.Context, htx string, p Pond) error {
	mode := p.FarmingMode
	if mode == "" {
		mode = ModeIntensive
	}
	_, err := s.pool.Exec(ctx, sqlSavePond, htx, p.Code, p.Name, p.AreaM2, p.HouseholdID, p.CanalCode, mode, p.RegNo, p.VietGAP)
	return err
}

func scanCanal(row pgx.Row) (CanalRoute, error) {
	var c CanalRoute
	err := row.Scan(&c.Code, &c.Name, &c.TideZone, &c.IntakeStatus)
	return c, err
}

func (s *PgStore) ListCanals(ctx context.Context, htx string) ([]CanalRoute, error) {
	rows, err := s.pool.Query(ctx, sqlListCanals, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (CanalRoute, error) { return scanCanal(row) })
}

func (s *PgStore) GetCanal(ctx context.Context, htx, code string) (CanalRoute, bool, error) {
	c, err := scanCanal(s.pool.QueryRow(ctx, sqlGetCanal, htx, code))
	if errors.Is(err, pgx.ErrNoRows) {
		return CanalRoute{}, false, nil
	}
	return c, err == nil, err
}

func (s *PgStore) SaveCanal(ctx context.Context, htx string, c CanalRoute) error {
	_, err := s.pool.Exec(ctx, sqlSaveCanal, htx, c.Code, c.Name, c.TideZone, c.IntakeStatus)
	return err
}

func (s *PgStore) ListPlans(ctx context.Context, htx, seasonCode string, limit int) ([]CropPlan, error) {
	rows, err := s.pool.Query(ctx, sqlListPlans, htx, seasonCode, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (CropPlan, error) {
		var p CropPlan
		err := row.Scan(&p.ID, &p.PondCode, &p.SeasonCode, &p.IntakeFrom, &p.IntakeTo, &p.StockOn, &p.SeedQuantity, &p.Note,
			&p.Status, &p.CreatedBySub, &p.CreatedByName, &p.CanalCode, &p.FarmingMode)
		return p, err
	})
}

// CreatePlan locks the canal row of the pond, looks for a PLANNED plan on that canal whose intake overlaps, and saves
// the new plan only when there is none, all in one transaction.
func (s *PgStore) CreatePlan(ctx context.Context, htx string, p CropPlan) (string, *PlanClash, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }() // a no-op once committed
	var canal string
	err = tx.QueryRow(ctx, sqlLockCanalOfPond, htx, p.PondCode).Scan(&canal)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, errNoCanal
	}
	if err != nil {
		return "", nil, err
	}
	from, to := p.IntakeFrom.Format(dateLayout), p.IntakeTo.Format(dateLayout)
	var clash PlanClash
	err = tx.QueryRow(ctx, sqlPlanClash, htx, canal, from, to).Scan(&clash.PondCode, &clash.IntakeFrom, &clash.IntakeTo)
	if err == nil {
		return "", &clash, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", nil, err
	}
	var id string
	err = tx.QueryRow(ctx, sqlInsertPlan, htx, p.PondCode, p.SeasonCode, from, to, p.StockOn.Format(dateLayout), p.SeedQuantity, p.Note,
		p.CreatedBySub, p.CreatedByName).Scan(&id)
	if err != nil {
		return "", nil, err
	}
	return id, nil, tx.Commit(ctx)
}

func (s *PgStore) CancelPlan(ctx context.Context, htx, id string) (bool, error) {
	tag, err := s.pool.Exec(ctx, sqlCancelPlan, htx, id)
	return tag.RowsAffected() == 1, err
}

func (s *PgStore) OpenPlans(ctx context.Context, htx, pondCode string, from time.Time) (int, error) {
	var n int
	err := s.pool.QueryRow(ctx, sqlOpenPlans, htx, pondCode, from.Format(dateLayout)).Scan(&n)
	return n, err
}

func (s *PgStore) SeasonDemands(ctx context.Context, htx string) ([]SeasonDemand, error) {
	rows, err := s.pool.Query(ctx, sqlSeasonDemands, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (SeasonDemand, error) {
		var d SeasonDemand
		err := row.Scan(&d.SeasonCode, &d.Ponds, &d.SeedQuantity, &d.FirstStockOn)
		return d, err
	})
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

func scanHatchery(row pgx.Row) (Hatchery, error) {
	var h Hatchery
	err := row.Scan(&h.Code, &h.Name, &h.Address, &h.LicenseNo, &h.Approved)
	return h, err
}

func (s *PgStore) ListHatcheries(ctx context.Context, htx string) ([]Hatchery, error) {
	rows, err := s.pool.Query(ctx, sqlListHatcheries, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Hatchery, error) { return scanHatchery(row) })
}

func (s *PgStore) GetHatchery(ctx context.Context, htx, code string) (Hatchery, bool, error) {
	h, err := scanHatchery(s.pool.QueryRow(ctx, sqlGetHatchery, htx, code))
	if errors.Is(err, pgx.ErrNoRows) {
		return Hatchery{}, false, nil
	}
	return h, err == nil, err
}

func (s *PgStore) SaveHatchery(ctx context.Context, htx string, h Hatchery) error {
	_, err := s.pool.Exec(ctx, sqlSaveHatchery, htx, h.Code, h.Name, h.Address, h.LicenseNo, h.Approved)
	return err
}

func (s *PgStore) HatcheryScores(ctx context.Context, htx string) ([]HatcheryScore, error) {
	rows, err := s.pool.Query(ctx, sqlHatcheryScores, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (HatcheryScore, error) {
		var h HatcheryScore
		err := row.Scan(&h.Code, &h.Batches, &h.Scored, &h.AvgSurvival)
		return h, err
	})
}

func scanCert(row pgx.Row) (QuarantineCert, error) {
	var c QuarantineCert
	err := row.Scan(&c.ID, &c.HatcheryCode, &c.CertNo, &c.IssuedOn, &c.FileKey, &c.Filename, &c.UploadedBySub, &c.UploadedByName, &c.CreatedAt)
	return c, err
}

func (s *PgStore) AddCert(ctx context.Context, htx string, c QuarantineCert) (string, error) {
	var id string
	err := s.pool.QueryRow(ctx, sqlAddCert, htx, c.HatcheryCode, c.CertNo, c.IssuedOn.Format(dateLayout), c.FileKey, c.Filename,
		c.UploadedBySub, c.UploadedByName).Scan(&id)
	return id, err
}

func (s *PgStore) ListCerts(ctx context.Context, htx string, limit int) ([]QuarantineCert, error) {
	rows, err := s.pool.Query(ctx, sqlListCerts, htx, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (QuarantineCert, error) { return scanCert(row) })
}

func (s *PgStore) GetCert(ctx context.Context, htx, id string) (QuarantineCert, bool, error) {
	c, err := scanCert(s.pool.QueryRow(ctx, sqlGetCert, htx, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return QuarantineCert{}, false, nil
	}
	return c, err == nil, err
}

func (s *PgStore) CreateSeedBatch(ctx context.Context, htx string, b SeedBatch) (string, error) {
	var id string
	err := s.pool.QueryRow(ctx, sqlCreateSeedBatch, htx, b.PondCode, b.PlanID, b.HatcheryCode, b.CertID, b.StockedOn.Format(dateLayout),
		b.PostCount, b.SeedSize, b.SPFVerified, b.CreatedBySub, b.CreatedByName).Scan(&id)
	return id, err
}

func (s *PgStore) ListSeedBatches(ctx context.Context, htx string, limit int) ([]SeedBatch, error) {
	rows, err := s.pool.Query(ctx, sqlListSeedBatches, htx, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (SeedBatch, error) {
		var b SeedBatch
		err := row.Scan(&b.ID, &b.PondCode, &b.PlanID, &b.HatcheryCode, &b.CertID, &b.CertNo, &b.StockedOn, &b.PostCount, &b.SeedSize,
			&b.SPFVerified, &b.SurvivalPct, &b.CreatedBySub, &b.CreatedByName)
		return b, err
	})
}

func (s *PgStore) SetSurvival(ctx context.Context, htx, id string, pct float64) (bool, error) {
	tag, err := s.pool.Exec(ctx, sqlSetSurvival, htx, id, pct)
	return tag.RowsAffected() == 1, err
}
