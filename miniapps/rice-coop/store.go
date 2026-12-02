// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Plot is one rice plot of a household. Its code is unique in the cooperative.
type Plot struct {
	Code            string
	Name            string
	HouseholdID     string // core.households.id, "" when no household is set
	HouseholdUserID string // the household's account, copied when the household is set; "" when none
	AreaM2          int
	AWDEnrolled     bool   // follows alternate wetting and drying
	Rotation        string // RICE_ONLY or RICE_SHRIMP
	ShrimpPondCode  string // shrimp-farm ponds.code, reference only
	Active          bool
}

// Season is one crop season of the cooperative. Status is OPEN or CLOSED.
type Season struct {
	Code, Name, SowFrom, SowTo, Status string
}

// Planting is one plot sown in one season. ShrimpSeasonCode is a reference to shrimp-farm, text only.
type Planting struct {
	SeasonCode, PlotCode, Variety string
	DurationDays                  int
	SowedOn, ShrimpSeasonCode     string
}

// Stage is one milestone of a planting. DoneOn is "" while not done.
type Stage struct {
	SeasonCode, PlotCode, Stage, PlannedOn, DoneOn string
}

// InputLog is one line of the input log (seed, fertilizer, pesticide, other).
type InputLog struct {
	ID, SeasonCode, PlotCode, AppliedOn, Kind, Product, Unit string
	Amount                                                   float64
	RecordedBySub, RecordedByName                            string
}

// WaterReading is one AWD reading. It is never changed or deleted. Source is "form" or "message" (then ApprovedBySub is set).
type WaterReading struct {
	ID, PlotCode, MeasuredOn                                       string
	LevelCm                                                        int
	PhotoKey, Source, RecordedBySub, RecordedByName, ApprovedBySub string
}

// RiceLot is one harvest of a planting; MoisturePct is nil when not measured.
type RiceLot struct {
	Code, SeasonCode, PlotCode, HarvestedOn string
	WeightKg                                int
	MoisturePct                             *float64
	RecordedBySub, RecordedByName           string
}

// InputInput, ReadingInput and LotInput carry what a form or an action sends. OwnerSub is set for a farmer: the plot must belong
// to the household whose account is this sub (judged on the locked plot row); "" means the office, which writes on every plot.
type InputInput struct {
	SeasonCode, PlotCode, AppliedOn, Kind, Product, Unit string
	Amount                                               float64
	RecordedBySub, RecordedByName, OwnerSub              string
}

type ReadingInput struct {
	PlotCode, MeasuredOn                                                     string
	LevelCm                                                                  int
	PhotoKey, Source, RecordedBySub, RecordedByName, ApprovedBySub, OwnerSub string
}

type LotInput struct {
	SeasonCode, PlotCode, HarvestedOn string
	WeightKg                          int
	MoisturePct                       *float64
	RecordedBySub, RecordedByName     string
}

// PlotVerdict is the read-only answer of the plot_awd check. Known is false when the plot does not exist.
type PlotVerdict struct{ Known, Active, AWD, HasReading bool }

// TxResult is what a transaction wrote, handed to its TxHook: the audit entries and the event are built from it.
type TxResult struct {
	Reading     *WaterReading // AddReading: the reading written
	Lot         *RiceLot      // AddLot: the lot written
	HouseholdID string        // AddLot: the household of the plot ("" when none), for the event
}

// TxHook runs inside the transaction of a mutating method, after the data writes and before the commit (the audit entries, the
// event). An error rolls everything back and comes out as *CoreNotAccepted.
type TxHook func(ctx context.Context, written TxResult) error

// Typed errors. The handlers of the next tasks map them to a status and a Vietnamese message.
type WindowError struct{ Field, Min, Max string }

func (e *WindowError) Error() string {
	return fmt.Sprintf("Ngày %s phải từ %s đến %s.", e.Field, e.Min, e.Max)
}

// DuplicateReadingError: the plot already has a reading on that day.
type DuplicateReadingError struct{ Plot, Day string }

func (e *DuplicateReadingError) Error() string {
	return fmt.Sprintf("Thửa %s đã có số đo ngày %s", e.Plot, dayVI(e.Day))
}

// SeasonClosedError: a planting, input or lot was written in a closed season.
type SeasonClosedError struct{ Season string }

func (e *SeasonClosedError) Error() string {
	return fmt.Sprintf("Vụ %s đã đóng, không ghi thêm gieo sạ, vật tư hay lô thu hoạch.", e.Season)
}

// NotYourPlotError: a farmer wrote on a plot that is not their household's (judged on the locked row).
type NotYourPlotError struct{ Plot string }

func (e *NotYourPlotError) Error() string {
	return "Bạn chỉ ghi được trên thửa ruộng của hộ mình."
}

type RuleError struct{ MessageVI string }

func (e *RuleError) Error() string { return e.MessageVI }

// DuplicateKeyRetry: a lot code kept clashing with a concurrent writer.
type DuplicateKeyRetry struct{}

func (e *DuplicateKeyRetry) Error() string { return "không đánh số được mã, thử lại" }

// CoreNotAccepted: the core did not take the audit entry or the event, so nothing was written.
type CoreNotAccepted struct{ Err error }

func (e *CoreNotAccepted) Error() string { return "Lõi chưa nhận được, chưa ghi; thử lại" }
func (e *CoreNotAccepted) Unwrap() error { return e.Err }

// dayVI shows a day as dd/mm/yyyy.
func dayVI(day string) string {
	if len(day) == 10 {
		return day[8:] + "/" + day[5:7] + "/" + day[:4]
	}
	return day
}

// Store is everything the handlers need from the database. Every method takes the cooperative first.
type Store interface {
	Plots(ctx context.Context, htx string) ([]Plot, error)
	Plot(ctx context.Context, htx, code string) (Plot, bool, error)
	SavePlot(ctx context.Context, htx string, p Plot) error // creates or updates; saving brings a stopped plot back
	DeactivatePlot(ctx context.Context, htx, code string) error

	Seasons(ctx context.Context, htx string) ([]Season, error)
	Season(ctx context.Context, htx, code string) (Season, []Planting, []Stage, bool, error)
	SaveSeason(ctx context.Context, htx string, s Season) error // the window is editable only while the season has no planting
	CloseSeason(ctx context.Context, htx, code string) error

	// AddPlanting creates the planting and its six stages in one transaction. A sowing outside the season window is stored
	// (sowedOutsideSeason gives the page its warning).
	// A sowing day that is today or earlier marks the SOWING stage done on that day (today is the Vietnam day).
	AddPlanting(ctx context.Context, htx string, p Planting, today, createdBySub, createdByName string) error
	// SaveStage changes the planned day (plannedOn nil: unchanged) and the done day (doneOn nil: unchanged, "" clears it).
	SaveStage(ctx context.Context, htx, season, plot, stage string, plannedOn, doneOn *string) error

	AddInput(ctx context.Context, htx string, in InputInput, today string) (InputLog, error)
	Inputs(ctx context.Context, htx, plot string, limit int) ([]InputLog, error) // plot "" means every plot

	AddReading(ctx context.Context, htx string, in ReadingInput, today string, hook TxHook) (WaterReading, error)
	Readings(ctx context.Context, htx, plot string, days int, today string) ([]WaterReading, error) // the last days days counted from today (the route's Vietnam day); plot "" means every plot
	Reading(ctx context.Context, htx, id string) (WaterReading, bool, error)
	PlotAWD(ctx context.Context, htx, plot, day string) (PlotVerdict, error) // read only, takes no lock

	AddLot(ctx context.Context, htx string, in LotInput, today string, hook TxHook) (RiceLot, error)
	Lots(ctx context.Context, htx string, limit int) ([]RiceLot, error)
	// HarvestWeight is the weight of the lots harvested in [from, to), nil when there are none.
	HarvestWeight(ctx context.Context, htx string, from, to time.Time) (*float64, error)

	Overview(ctx context.Context, htx, today string) (Overview, error)
	// DueStages lists the undone stages of active plots in open seasons planned in [today, today + withinDays] (SOWING left out), earliest first.
	DueStages(ctx context.Context, htx, today string, withinDays, limit int) ([]Stage, error)
	// MarkStageReminded records that the reminder of a stage was sent, so season-watch stops suggesting it (a new planned day clears it).
	MarkStageReminded(ctx context.Context, htx, season, plot, stage, day string) error
	// Seed writes the demo of spec 4.6 relative to today, only when the cooperative has no plot yet; no window checks.
	Seed(ctx context.Context, htx, today string) (SeedCounts, error)
}

const (
	plotColumns = `code, name, COALESCE(household_id, ''), COALESCE(household_user_id, ''), area_m2, awd_enrolled, rotation, COALESCE(shrimp_pond_code, ''), active`

	sqlListPlots = `SELECT ` + plotColumns + ` FROM plots WHERE htx_code = $1 ORDER BY code`
	sqlGetPlot   = `SELECT ` + plotColumns + ` FROM plots WHERE htx_code = $1 AND code = $2`
	sqlSavePlot  = `INSERT INTO plots (htx_code, code, name, household_id, household_user_id, area_m2, awd_enrolled, rotation, shrimp_pond_code)
VALUES ($1, $2, $3, NULLIF($4, ''), NULLIF($5, ''), $6, $7, $8, NULLIF($9, ''))
ON CONFLICT (htx_code, code) DO UPDATE SET name = EXCLUDED.name, household_id = EXCLUDED.household_id, household_user_id = EXCLUDED.household_user_id,
  area_m2 = EXCLUDED.area_m2, awd_enrolled = EXCLUDED.awd_enrolled, rotation = EXCLUDED.rotation, shrimp_pond_code = EXCLUDED.shrimp_pond_code, active = true`
	sqlDeactivatePlot = `UPDATE plots SET active = false WHERE htx_code = $1 AND code = $2`

	// The row locks. A write takes the season row first, then the plot row (store_test.go pins the order), shared: CloseSeason and
	// DeactivatePlot update the row, so they wait for the writers already in and the writers after them see the new state.
	sqlLockSeason          = `SELECT status FROM seasons WHERE htx_code = $1 AND code = $2 FOR SHARE`
	sqlLockSeasonForUpdate = `SELECT status FROM seasons WHERE htx_code = $1 AND code = $2 FOR UPDATE`
	sqlLockPlot            = `SELECT active, awd_enrolled, COALESCE(household_id, ''), COALESCE(household_user_id, '') FROM plots WHERE htx_code = $1 AND code = $2 FOR SHARE`

	seasonColumns   = `code, name, to_char(sow_from, 'YYYY-MM-DD'), to_char(sow_to, 'YYYY-MM-DD'), status`
	sqlListSeasons  = `SELECT ` + seasonColumns + ` FROM seasons WHERE htx_code = $1 ORDER BY sow_from DESC, code DESC`
	sqlGetSeason    = `SELECT ` + seasonColumns + ` FROM seasons WHERE htx_code = $1 AND code = $2`
	sqlInsertSeason = `INSERT INTO seasons (htx_code, code, name, sow_from, sow_to) VALUES ($1, $2, $3, $4::date, $5::date)`
	sqlUpdateSeason = `UPDATE seasons SET name = $3, sow_from = $4::date, sow_to = $5::date WHERE htx_code = $1 AND code = $2`
	sqlCloseSeason  = `UPDATE seasons SET status = 'CLOSED' WHERE htx_code = $1 AND code = $2`
	sqlCountPlants  = `SELECT count(*) FROM plantings WHERE htx_code = $1 AND season_code = $2`

	plantingColumns   = `season_code, plot_code, variety, duration_days, to_char(sowed_on, 'YYYY-MM-DD'), COALESCE(shrimp_season_code, '')`
	sqlListPlantings  = `SELECT ` + plantingColumns + ` FROM plantings WHERE htx_code = $1 AND season_code = $2 ORDER BY plot_code`
	sqlHasPlanting    = `SELECT EXISTS (SELECT 1 FROM plantings WHERE htx_code = $1 AND season_code = $2 AND plot_code = $3)`
	sqlInsertPlanting = `INSERT INTO plantings (htx_code, season_code, plot_code, variety, duration_days, sowed_on, shrimp_season_code, created_by_sub, created_by_name)
VALUES ($1, $2, $3, $4, $5, $6::date, NULLIF($7, ''), $8, $9)`

	stageColumns   = `season_code, plot_code, stage, to_char(planned_on, 'YYYY-MM-DD'), COALESCE(to_char(done_on, 'YYYY-MM-DD'), '')`
	sqlListStages  = `SELECT ` + stageColumns + ` FROM stages WHERE htx_code = $1 AND season_code = $2 ORDER BY plot_code, planned_on, stage`
	sqlInsertStage = `INSERT INTO stages (htx_code, season_code, plot_code, stage, planned_on) VALUES ($1, $2, $3, $4, $5::date)`
	sqlUpdateStage = `UPDATE stages SET planned_on = COALESCE($5::text::date, planned_on),
  done_on = CASE WHEN $6::text IS NULL THEN done_on WHEN $6::text = '' THEN NULL ELSE $6::text::date END,
  reminded_on = CASE WHEN $5::text IS NULL THEN reminded_on ELSE NULL END
WHERE htx_code = $1 AND season_code = $2 AND plot_code = $3 AND stage = $4`
	sqlMarkHarvest = `UPDATE stages SET done_on = COALESCE(done_on, $4::date) WHERE htx_code = $1 AND season_code = $2 AND plot_code = $3 AND stage = 'HARVEST'`

	inputColumns   = `id::text, season_code, plot_code, to_char(applied_on, 'YYYY-MM-DD'), kind, product, amount::float8, unit, recorded_by_sub, recorded_by_name`
	sqlListInputs  = `SELECT ` + inputColumns + ` FROM input_logs WHERE htx_code = $1 AND ($2::text = '' OR plot_code = $2::text) ORDER BY applied_on DESC, created_at DESC LIMIT $3`
	sqlInsertInput = `INSERT INTO input_logs (htx_code, season_code, plot_code, applied_on, kind, product, amount, unit, recorded_by_sub, recorded_by_name)
VALUES ($1, $2, $3, $4::date, $5, $6, $7::float8, $8, $9, $10) RETURNING ` + inputColumns

	readingColumns = `id::text, plot_code, to_char(measured_on, 'YYYY-MM-DD'), level_cm, COALESCE(photo_key, ''), source, recorded_by_sub, recorded_by_name, COALESCE(approved_by_sub, '')`
	// days days: today and the days - 1 before it, counted from the day the route passes (the same day the writes use).
	sqlListReadings = `SELECT ` + readingColumns + ` FROM water_readings WHERE htx_code = $1 AND ($2::text = '' OR plot_code = $2::text)
AND measured_on > $4::date - $3::int AND measured_on <= $4::date ORDER BY measured_on DESC, plot_code, created_at DESC`
	sqlGetReading    = `SELECT ` + readingColumns + ` FROM water_readings WHERE htx_code = $1 AND id = $2::uuid`
	sqlHasReading    = `SELECT EXISTS (SELECT 1 FROM water_readings WHERE htx_code = $1 AND plot_code = $2 AND measured_on = $3::date)`
	sqlInsertReading = `INSERT INTO water_readings (htx_code, plot_code, measured_on, level_cm, photo_key, source, recorded_by_sub, recorded_by_name, approved_by_sub)
VALUES ($1, $2, $3::date, $4, NULLIF($5, ''), $6, $7, $8, NULLIF($9, '')) RETURNING id::text`

	lotColumns       = `lot_code, season_code, plot_code, to_char(harvested_on, 'YYYY-MM-DD'), weight_kg, moisture_pct::float8, recorded_by_sub, recorded_by_name`
	sqlListLots      = `SELECT ` + lotColumns + ` FROM harvest_lots WHERE htx_code = $1 ORDER BY harvested_on DESC, lot_code DESC LIMIT $2`
	sqlHarvestWeight = `SELECT sum(weight_kg)::float8 FROM harvest_lots WHERE htx_code = $1 AND harvested_on >= $2::date AND harvested_on < $3::date`
	sqlMaxLotNumber  = `SELECT COALESCE(max(substring(lot_code from char_length($2::text) + 1)::int), 0) FROM harvest_lots
WHERE htx_code = $1 AND starts_with(lot_code, $2::text) AND substring(lot_code from char_length($2::text) + 1) ~ '^[0-9]{1,6}$'`
	sqlCountPlots = `SELECT count(*) FROM plots WHERE htx_code = $1`
	sqlOverview   = `SELECT
  (SELECT count(*) FROM plots WHERE htx_code = $1 AND active),
  (SELECT count(*) FROM plots WHERE htx_code = $1 AND active AND awd_enrolled),
  (SELECT count(DISTINCT w.plot_code) FROM water_readings w JOIN plots p ON p.htx_code = w.htx_code AND p.code = w.plot_code
    WHERE w.htx_code = $1 AND p.active AND p.awd_enrolled AND w.measured_on > $2::date - 7 AND w.measured_on <= $2::date),
  (SELECT count(*) FROM stages st JOIN seasons s ON s.htx_code = st.htx_code AND s.code = st.season_code
    JOIN plots p ON p.htx_code = st.htx_code AND p.code = st.plot_code
    WHERE st.htx_code = $1 AND st.done_on IS NULL AND s.status = 'OPEN' AND p.active AND st.stage <> 'SOWING' AND st.planned_on BETWEEN $2::date AND $2::date + 6),
  (SELECT COALESCE(sum(l.weight_kg), 0) FROM harvest_lots l JOIN seasons s ON s.htx_code = l.htx_code AND s.code = l.season_code
    WHERE l.htx_code = $1 AND s.status = 'OPEN')`
	sqlDueStages = `SELECT st.season_code, st.plot_code, st.stage, to_char(st.planned_on, 'YYYY-MM-DD'), ''
FROM stages st JOIN seasons s ON s.htx_code = st.htx_code AND s.code = st.season_code JOIN plots p ON p.htx_code = st.htx_code AND p.code = st.plot_code
WHERE st.htx_code = $1 AND st.done_on IS NULL AND st.reminded_on IS NULL AND st.stage <> 'SOWING' AND s.status = 'OPEN' AND p.active
  AND st.planned_on BETWEEN $2::date AND $2::date + $3::int
ORDER BY st.planned_on, st.plot_code, st.stage LIMIT $4`
	sqlMarkReminded = `UPDATE stages SET reminded_on = $5::date WHERE htx_code = $1 AND season_code = $2 AND plot_code = $3 AND stage = $4 AND reminded_on IS NULL`
	sqlInsertLot    = `INSERT INTO harvest_lots (htx_code, lot_code, season_code, plot_code, harvested_on, weight_kg, moisture_pct, recorded_by_sub, recorded_by_name)
VALUES ($1, $2, $3, $4, $5::date, $6, $7::float8, $8, $9)`
)

// allSQL lists every statement, for the test that checks them all.
var allSQL = []string{
	sqlListPlots, sqlGetPlot, sqlSavePlot, sqlDeactivatePlot, sqlLockSeason, sqlLockSeasonForUpdate, sqlLockPlot,
	sqlListSeasons, sqlGetSeason, sqlInsertSeason, sqlUpdateSeason, sqlCloseSeason, sqlCountPlants,
	sqlListPlantings, sqlHasPlanting, sqlInsertPlanting, sqlListStages, sqlInsertStage, sqlUpdateStage, sqlMarkHarvest,
	sqlListInputs, sqlInsertInput, sqlListReadings, sqlGetReading, sqlHasReading, sqlInsertReading,
	sqlListLots, sqlHarvestWeight, sqlMaxLotNumber, sqlInsertLot, sqlCountPlots, sqlOverview, sqlDueStages, sqlMarkReminded,
}

// maxCodeAttempts is how often a lot is numbered again after a clash on the unique key.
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

func scanPlot(row pgx.Row) (Plot, error) {
	var p Plot
	err := row.Scan(&p.Code, &p.Name, &p.HouseholdID, &p.HouseholdUserID, &p.AreaM2, &p.AWDEnrolled, &p.Rotation, &p.ShrimpPondCode, &p.Active)
	return p, err
}

func (s *PgStore) Plots(ctx context.Context, htx string) ([]Plot, error) {
	rows, err := s.pool.Query(ctx, sqlListPlots, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Plot, error) { return scanPlot(row) })
}

func (s *PgStore) Plot(ctx context.Context, htx, code string) (Plot, bool, error) {
	p, err := scanPlot(s.pool.QueryRow(ctx, sqlGetPlot, htx, code))
	if errors.Is(err, pgx.ErrNoRows) {
		return Plot{}, false, nil
	}
	return p, err == nil, err
}

func (s *PgStore) SavePlot(ctx context.Context, htx string, p Plot) error {
	if err := validatePlot(p); err != nil {
		return err
	}
	_, err := s.pool.Exec(ctx, sqlSavePlot, htx, p.Code, p.Name, p.HouseholdID, p.HouseholdUserID, p.AreaM2, p.AWDEnrolled, p.Rotation, p.ShrimpPondCode)
	return err
}

func (s *PgStore) DeactivatePlot(ctx context.Context, htx, code string) error {
	_, err := s.pool.Exec(ctx, sqlDeactivatePlot, htx, code)
	return err
}

func scanSeason(row pgx.Row) (Season, error) {
	var x Season
	err := row.Scan(&x.Code, &x.Name, &x.SowFrom, &x.SowTo, &x.Status)
	return x, err
}

func (s *PgStore) Seasons(ctx context.Context, htx string) ([]Season, error) {
	rows, err := s.pool.Query(ctx, sqlListSeasons, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Season, error) { return scanSeason(row) })
}

func (s *PgStore) Season(ctx context.Context, htx, code string) (Season, []Planting, []Stage, bool, error) {
	season, err := scanSeason(s.pool.QueryRow(ctx, sqlGetSeason, htx, code))
	if errors.Is(err, pgx.ErrNoRows) {
		return Season{}, nil, nil, false, nil
	}
	if err != nil {
		return Season{}, nil, nil, false, err
	}
	rows, err := s.pool.Query(ctx, sqlListPlantings, htx, code)
	if err != nil {
		return Season{}, nil, nil, false, err
	}
	plantings, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Planting, error) {
		var p Planting
		err := row.Scan(&p.SeasonCode, &p.PlotCode, &p.Variety, &p.DurationDays, &p.SowedOn, &p.ShrimpSeasonCode)
		return p, err
	})
	if err != nil {
		return Season{}, nil, nil, false, err
	}
	rows, err = s.pool.Query(ctx, sqlListStages, htx, code)
	if err != nil {
		return Season{}, nil, nil, false, err
	}
	stages, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Stage, error) {
		var x Stage
		err := row.Scan(&x.SeasonCode, &x.PlotCode, &x.Stage, &x.PlannedOn, &x.DoneOn)
		return x, err
	})
	return season, plantings, stages, err == nil, err
}

// SaveSeason creates a season, or renames it; its window can change only while it has no planting (judged on the locked row).
func (s *PgStore) SaveSeason(ctx context.Context, htx string, x Season) error {
	if err := validateSeason(x); err != nil {
		return err
	}
	return s.inTx(ctx, func(tx pgx.Tx) error {
		var status string
		err := tx.QueryRow(ctx, sqlLockSeasonForUpdate, htx, x.Code).Scan(&status)
		if errors.Is(err, pgx.ErrNoRows) {
			_, err = tx.Exec(ctx, sqlInsertSeason, htx, x.Code, x.Name, x.SowFrom, x.SowTo)
			if isUniqueViolation(err) { // a concurrent creator of the same code
				return &RuleError{"Vụ " + x.Code + " đã có."}
			}
			return err
		}
		if err != nil {
			return err
		}
		current, err := scanSeason(tx.QueryRow(ctx, sqlGetSeason, htx, x.Code))
		if err != nil {
			return err
		}
		if current.SowFrom != x.SowFrom || current.SowTo != x.SowTo {
			var plantings int
			if err := tx.QueryRow(ctx, sqlCountPlants, htx, x.Code).Scan(&plantings); err != nil {
				return err
			}
			if plantings > 0 {
				return &RuleError{"Vụ " + x.Code + " đã có gieo sạ, không sửa được khung xuống giống."}
			}
		}
		_, err = tx.Exec(ctx, sqlUpdateSeason, htx, x.Code, x.Name, x.SowFrom, x.SowTo)
		return err
	})
}

func (s *PgStore) CloseSeason(ctx context.Context, htx, code string) error {
	tag, err := s.pool.Exec(ctx, sqlCloseSeason, htx, code)
	if err == nil && tag.RowsAffected() == 0 {
		return &RuleError{"Không có vụ " + code + "."}
	}
	return err
}

// lockSeason takes the shared row lock of the season; a missing season is a *RuleError, a closed one a *SeasonClosedError.
func lockSeason(ctx context.Context, tx pgx.Tx, htx, code string) error {
	var status string
	err := tx.QueryRow(ctx, sqlLockSeason, htx, code).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return &RuleError{"Không có vụ " + code + "."}
	}
	if err != nil {
		return err
	}
	if status == "CLOSED" {
		return &SeasonClosedError{Season: code}
	}
	return nil
}

// lockPlot takes the shared row lock of the plot and returns its household; a missing or stopped plot is a *RuleError, and a
// plot that is not the owner's is a *NotYourPlotError (ownerSub "" means no owner check: the office). needActive refuses a stopped
// plot (a new planting, an AWD reading); inputs and lots go on being recorded on a plot stopped mid-season. needAWD also refuses a
// plot that does not follow AWD.
func lockPlot(ctx context.Context, tx pgx.Tx, htx, code, ownerSub string, needActive, needAWD bool) (householdID string, err error) {
	var active, awd bool
	var userID string
	err = tx.QueryRow(ctx, sqlLockPlot, htx, code).Scan(&active, &awd, &householdID, &userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", &RuleError{"Không có thửa ruộng " + code + "."}
	}
	if err != nil {
		return "", err
	}
	if ownerSub != "" && userID != ownerSub {
		return "", &NotYourPlotError{Plot: code}
	}
	if needActive && !active {
		return "", &RuleError{"Thửa " + code + " đã ngừng hoạt động."}
	}
	if needAWD && !awd {
		return "", &RuleError{"Thửa " + code + " không theo dõi AWD."}
	}
	return householdID, nil
}

func (s *PgStore) AddPlanting(ctx context.Context, htx string, p Planting, today, createdBySub, createdByName string) error {
	if err := validatePlanting(p); err != nil {
		return err
	}
	return s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockSeason(ctx, tx, htx, p.SeasonCode); err != nil {
			return err
		}
		if _, err := lockPlot(ctx, tx, htx, p.PlotCode, "", true, false); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, sqlInsertPlanting, htx, p.SeasonCode, p.PlotCode, p.Variety, p.DurationDays, p.SowedOn, p.ShrimpSeasonCode, createdBySub, createdByName); err != nil {
			if isUniqueViolation(err) {
				return &RuleError{"Thửa " + p.PlotCode + " đã gieo sạ trong vụ " + p.SeasonCode + "."}
			}
			return err
		}
		for _, d := range stageDates(p.SowedOn, p.DurationDays) {
			if _, err := tx.Exec(ctx, sqlInsertStage, htx, p.SeasonCode, p.PlotCode, d.Stage, d.PlannedOn); err != nil {
				return err
			}
		}
		if p.SowedOn <= today { // the sowing that is recorded has been done
			if _, err := tx.Exec(ctx, sqlUpdateStage, htx, p.SeasonCode, p.PlotCode, "SOWING", nil, &p.SowedOn); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *PgStore) SaveStage(ctx context.Context, htx, season, plot, stage string, plannedOn, doneOn *string) error {
	if plannedOn != nil && !validDate(*plannedOn) {
		return &RuleError{"Ngày dự kiến không hợp lệ."}
	}
	if doneOn != nil && *doneOn != "" && !validDate(*doneOn) {
		return &RuleError{"Ngày làm không hợp lệ."}
	}
	tag, err := s.pool.Exec(ctx, sqlUpdateStage, htx, season, plot, stage, plannedOn, doneOn)
	if err == nil && tag.RowsAffected() == 0 {
		return &RuleError{"Không có mốc " + stage + " của thửa " + plot + " trong vụ " + season + "."}
	}
	return err
}

func (s *PgStore) AddInput(ctx context.Context, htx string, in InputInput, today string) (InputLog, error) {
	if !inWindow(in.AppliedOn, today, inputBackDays) {
		return InputLog{}, &WindowError{"applied_on", addDays(today, -inputBackDays), today}
	}
	if err := validateInput(in); err != nil {
		return InputLog{}, err
	}
	var out InputLog
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockSeason(ctx, tx, htx, in.SeasonCode); err != nil {
			return err
		}
		if _, err := lockPlot(ctx, tx, htx, in.PlotCode, in.OwnerSub, false, false); err != nil {
			return err
		}
		if err := requirePlanting(ctx, tx, htx, in.SeasonCode, in.PlotCode); err != nil {
			return err
		}
		return tx.QueryRow(ctx, sqlInsertInput, htx, in.SeasonCode, in.PlotCode, in.AppliedOn, in.Kind, in.Product, in.Amount, in.Unit, in.RecordedBySub, in.RecordedByName).
			Scan(&out.ID, &out.SeasonCode, &out.PlotCode, &out.AppliedOn, &out.Kind, &out.Product, &out.Amount, &out.Unit, &out.RecordedBySub, &out.RecordedByName)
	})
	if err != nil {
		return InputLog{}, err
	}
	return out, nil
}

// requirePlanting: inputs and lots belong to a planting (the table has the foreign key; this gives the form a message).
func requirePlanting(ctx context.Context, tx pgx.Tx, htx, season, plot string) error {
	var has bool
	if err := tx.QueryRow(ctx, sqlHasPlanting, htx, season, plot).Scan(&has); err != nil {
		return err
	}
	if !has {
		return &RuleError{"Thửa " + plot + " chưa gieo sạ trong vụ " + season + "."}
	}
	return nil
}

func (s *PgStore) Inputs(ctx context.Context, htx, plot string, limit int) ([]InputLog, error) {
	rows, err := s.pool.Query(ctx, sqlListInputs, htx, plot, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (InputLog, error) {
		var x InputLog
		err := row.Scan(&x.ID, &x.SeasonCode, &x.PlotCode, &x.AppliedOn, &x.Kind, &x.Product, &x.Amount, &x.Unit, &x.RecordedBySub, &x.RecordedByName)
		return x, err
	})
}

func scanReading(row pgx.Row) (WaterReading, error) {
	var r WaterReading
	err := row.Scan(&r.ID, &r.PlotCode, &r.MeasuredOn, &r.LevelCm, &r.PhotoKey, &r.Source, &r.RecordedBySub, &r.RecordedByName, &r.ApprovedBySub)
	return r, err
}

// AddReading writes one AWD reading, once per plot per day (the unique key is the judge, so two writers cannot both pass). A closed
// season does not matter: a reading belongs to the plot.
func (s *PgStore) AddReading(ctx context.Context, htx string, in ReadingInput, today string, hook TxHook) (WaterReading, error) {
	if !inWindow(in.MeasuredOn, today, measureBackDays) {
		return WaterReading{}, &WindowError{"measured_on", addDays(today, -measureBackDays), today}
	}
	if err := validateReading(in); err != nil {
		return WaterReading{}, err
	}
	var out WaterReading
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		if _, err := lockPlot(ctx, tx, htx, in.PlotCode, in.OwnerSub, true, true); err != nil {
			return err
		}
		out = WaterReading{PlotCode: in.PlotCode, MeasuredOn: in.MeasuredOn, LevelCm: in.LevelCm, PhotoKey: in.PhotoKey, Source: in.Source,
			RecordedBySub: in.RecordedBySub, RecordedByName: in.RecordedByName, ApprovedBySub: in.ApprovedBySub}
		err := tx.QueryRow(ctx, sqlInsertReading, htx, out.PlotCode, out.MeasuredOn, out.LevelCm, out.PhotoKey, out.Source, out.RecordedBySub, out.RecordedByName, out.ApprovedBySub).Scan(&out.ID)
		if isUniqueViolation(err) {
			return &DuplicateReadingError{Plot: in.PlotCode, Day: in.MeasuredOn}
		}
		if err != nil {
			return err
		}
		return runHook(ctx, hook, TxResult{Reading: &out})
	})
	if err != nil {
		return WaterReading{}, err
	}
	return out, nil
}

func (s *PgStore) Readings(ctx context.Context, htx, plot string, days int, today string) ([]WaterReading, error) {
	if !validDate(today) {
		return nil, errors.New("today is not a date")
	}
	rows, err := s.pool.Query(ctx, sqlListReadings, htx, plot, days, today)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (WaterReading, error) { return scanReading(row) })
}

func (s *PgStore) Reading(ctx context.Context, htx, id string) (WaterReading, bool, error) {
	if !uuidPattern.MatchString(id) {
		return WaterReading{}, false, nil
	}
	r, err := scanReading(s.pool.QueryRow(ctx, sqlGetReading, htx, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return WaterReading{}, false, nil
	}
	return r, err == nil, err
}

// PlotAWD is the plot_awd check without a lock: it never writes, so a race only makes the answer one step old.
func (s *PgStore) PlotAWD(ctx context.Context, htx, plot, day string) (PlotVerdict, error) {
	p, found, err := s.Plot(ctx, htx, plot)
	if err != nil || !found {
		return PlotVerdict{}, err
	}
	v := PlotVerdict{Known: true, Active: p.Active, AWD: p.AWDEnrolled}
	if !validDate(day) {
		return v, nil
	}
	err = s.pool.QueryRow(ctx, sqlHasReading, htx, plot, day).Scan(&v.HasReading)
	return v, err
}

func scanLot(row pgx.Row) (RiceLot, error) {
	var l RiceLot
	err := row.Scan(&l.Code, &l.SeasonCode, &l.PlotCode, &l.HarvestedOn, &l.WeightKg, &l.MoisturePct, &l.RecordedBySub, &l.RecordedByName)
	return l, err
}

func (s *PgStore) Lots(ctx context.Context, htx string, limit int) ([]RiceLot, error) {
	rows, err := s.pool.Query(ctx, sqlListLots, htx, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (RiceLot, error) { return scanLot(row) })
}

func (s *PgStore) AddLot(ctx context.Context, htx string, in LotInput, today string, hook TxHook) (RiceLot, error) {
	if !inWindow(in.HarvestedOn, today, harvestBackDays) {
		return RiceLot{}, &WindowError{"harvested_on", addDays(today, -harvestBackDays), today}
	}
	if err := validateLot(in); err != nil {
		return RiceLot{}, err
	}
	for attempt := 0; attempt < maxCodeAttempts; attempt++ {
		lot, err := s.tryLot(ctx, htx, in, hook)
		if !isUniqueViolation(err) {
			return lot, err
		}
	}
	return RiceLot{}, &DuplicateKeyRetry{}
}

// tryLot is one attempt: lock the season, then the plot, number the lot, save it and mark the HARVEST stage done.
func (s *PgStore) tryLot(ctx context.Context, htx string, in LotInput, hook TxHook) (RiceLot, error) {
	var lot RiceLot
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockSeason(ctx, tx, htx, in.SeasonCode); err != nil {
			return err
		}
		household, err := lockPlot(ctx, tx, htx, in.PlotCode, "", false, false)
		if err != nil {
			return err
		}
		if err := requirePlanting(ctx, tx, htx, in.SeasonCode, in.PlotCode); err != nil {
			return err
		}
		prefix := lotCode(in.PlotCode, in.HarvestedOn, 0)
		prefix = prefix[:len(prefix)-1] // "<plot>-<YYMMDD>-"
		var max int
		if err := tx.QueryRow(ctx, sqlMaxLotNumber, htx, prefix).Scan(&max); err != nil {
			return err
		}
		lot = RiceLot{Code: lotCode(in.PlotCode, in.HarvestedOn, max+1), SeasonCode: in.SeasonCode, PlotCode: in.PlotCode, HarvestedOn: in.HarvestedOn,
			WeightKg: in.WeightKg, MoisturePct: in.MoisturePct, RecordedBySub: in.RecordedBySub, RecordedByName: in.RecordedByName}
		if _, err := tx.Exec(ctx, sqlInsertLot, htx, lot.Code, lot.SeasonCode, lot.PlotCode, lot.HarvestedOn, lot.WeightKg, lot.MoisturePct, lot.RecordedBySub, lot.RecordedByName); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, sqlMarkHarvest, htx, lot.SeasonCode, lot.PlotCode, lot.HarvestedOn); err != nil {
			return err
		}
		return runHook(ctx, hook, TxResult{Lot: &lot, HouseholdID: household})
	})
	if err != nil {
		return RiceLot{}, err
	}
	return lot, nil
}

func (s *PgStore) Overview(ctx context.Context, htx, today string) (Overview, error) {
	if !validDate(today) {
		return Overview{}, errors.New("today is not a date")
	}
	var o Overview
	err := s.pool.QueryRow(ctx, sqlOverview, htx, today).Scan(&o.Plots, &o.AWDPlots, &o.AWDRead, &o.StagesDue, &o.KgOpen)
	return o, err
}

func (s *PgStore) DueStages(ctx context.Context, htx, today string, withinDays, limit int) ([]Stage, error) {
	if !validDate(today) {
		return nil, errors.New("today is not a date")
	}
	rows, err := s.pool.Query(ctx, sqlDueStages, htx, today, withinDays, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Stage, error) {
		var x Stage
		err := row.Scan(&x.SeasonCode, &x.PlotCode, &x.Stage, &x.PlannedOn, &x.DoneOn)
		return x, err
	})
}

// Seed writes the plan of the demo in one transaction, only when the cooperative has no plot yet, so a rerun on any day adds nothing.
func (s *PgStore) Seed(ctx context.Context, htx, today string) (SeedCounts, error) {
	if !validDate(today) {
		return SeedCounts{}, errors.New("today is not a date")
	}
	var counts SeedCounts
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		var existing int
		if err := tx.QueryRow(ctx, sqlCountPlots, htx).Scan(&existing); err != nil {
			return err
		}
		if existing > 0 {
			return nil
		}
		plan := demoPlan(today)
		for _, p := range plan.Plots {
			if _, err := tx.Exec(ctx, sqlSavePlot, htx, p.Code, p.Name, p.HouseholdID, p.HouseholdUserID, p.AreaM2, p.AWDEnrolled, p.Rotation, p.ShrimpPondCode); err != nil {
				return err
			}
			counts.Plots++
		}
		for _, x := range plan.Seasons {
			if _, err := tx.Exec(ctx, sqlInsertSeason, htx, x.Code, x.Name, x.SowFrom, x.SowTo); err != nil {
				return err
			}
		}
		done := map[string]bool{}
		for _, p := range plan.DoneAll {
			done[p.SeasonCode+"/"+p.PlotCode] = true
		}
		for _, p := range plan.Plantings {
			if _, err := tx.Exec(ctx, sqlInsertPlanting, htx, p.SeasonCode, p.PlotCode, p.Variety, p.DurationDays, p.SowedOn, p.ShrimpSeasonCode, "seed-demo", "Dữ liệu mẫu"); err != nil {
				return err
			}
			for _, d := range stageDates(p.SowedOn, p.DurationDays) {
				if _, err := tx.Exec(ctx, sqlInsertStage, htx, p.SeasonCode, p.PlotCode, d.Stage, d.PlannedOn); err != nil {
					return err
				}
				if done[p.SeasonCode+"/"+p.PlotCode] || (d.Stage == "SOWING" && p.SowedOn <= today) { // a closed season's stages are all done; an open one's only the sowing, as AddPlanting leaves it
					day := d.PlannedOn
					if _, err := tx.Exec(ctx, sqlUpdateStage, htx, p.SeasonCode, p.PlotCode, d.Stage, nil, &day); err != nil {
						return err
					}
				}
			}
			counts.Plantings++
		}
		for _, r := range plan.Readings {
			if _, err := tx.Exec(ctx, sqlInsertReading, htx, r.PlotCode, r.MeasuredOn, r.LevelCm, "", "form", "seed-demo", "Dữ liệu mẫu", ""); err != nil {
				return err
			}
			counts.Readings++
		}
		for _, in := range plan.Inputs {
			if _, err := tx.Exec(ctx, sqlInsertInput, htx, in.SeasonCode, in.PlotCode, in.AppliedOn, in.Kind, in.Product, in.Amount, in.Unit, in.RecordedBySub, in.RecordedByName); err != nil {
				return err
			}
		}
		for _, l := range plan.Lots {
			if _, err := tx.Exec(ctx, sqlInsertLot, htx, l.Code, l.SeasonCode, l.PlotCode, l.HarvestedOn, l.WeightKg, l.MoisturePct, l.RecordedBySub, l.RecordedByName); err != nil {
				return err
			}
			counts.Lots++
		}
		_, err := tx.Exec(ctx, sqlCloseSeason, htx, "HT26") // closed last: the plan writes its plantings and lot first
		return err
	})
	if err != nil {
		return SeedCounts{}, err
	}
	return counts, nil
}

func (s *PgStore) MarkStageReminded(ctx context.Context, htx, season, plot, stage, day string) error {
	if !validDate(day) {
		return errors.New("day is not a date")
	}
	_, err := s.pool.Exec(ctx, sqlMarkReminded, htx, season, plot, stage, day)
	return err
}

func (s *PgStore) HarvestWeight(ctx context.Context, htx string, from, to time.Time) (*float64, error) {
	var kg *float64
	err := s.pool.QueryRow(ctx, sqlHarvestWeight, htx, from.Format(dateFormat), to.Format(dateFormat)).Scan(&kg)
	return kg, err
}
