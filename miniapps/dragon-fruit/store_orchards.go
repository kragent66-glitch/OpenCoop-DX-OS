// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// Orchard is one dragon fruit orchard of a cooperative.
type Orchard struct {
	ID             string
	Code           string
	Name           string
	HouseholdID    string // a household of the core, or "" when none is set
	AreaM2         int
	PillarCount    int
	Variety        string // white, red or yellow
	PlantedYear    int
	PUCID          string // the growing-area code of the orchard, or ""
	PUCCode        string // read with the orchard, for the pages
	VietGAPFileKey string
	Active         bool
}

// Cycle is one flowering cycle; several can be open on one orchard at the same time.
type Cycle struct {
	ID                string
	OrchardID         string
	CycleCode         string
	Kind              string // NATURAL or LIGHTING
	BloomOn           time.Time
	ExpectedHarvestOn time.Time
	EstimatedKg       float64
	Status            string // OPEN, HARVESTING or CLOSED
}

// LightingLog is one stretch of night lighting of a LIGHTING cycle.
type LightingLog struct {
	ID            string
	OrchardID     string
	CycleID       string
	CycleCode     string // read with the log, for the pages
	StartedOn     time.Time
	Nights        int
	PillarsLit    int
	KWh           float64
	CostVND       int64
	AdvancedByHTX bool   // the cooperative paid the electricity in advance
	HouseholdID   string // the orchard's household, for the event of an advance; not a column of the log
	RecordedBySub string
	CreatedAt     time.Time
}

// OrchardTotals are the numbers of the overview cards.
type OrchardTotals struct {
	Orchards   int
	Pillars    int
	OpenCycles int
}

// OrchardStore keeps the orchards, their flowering cycles and the lighting logs.
type OrchardStore interface {
	ListOrchards(ctx context.Context, htx string) ([]Orchard, error)
	GetOrchard(ctx context.Context, htx, code string) (Orchard, bool, error)
	SaveOrchard(ctx context.Context, htx string, orchard Orchard) error // creates, changes, or brings back a stopped orchard
	DeactivateOrchard(ctx context.Context, htx, code string) error
	SetOrchardVietGAP(ctx context.Context, htx, code, key string) (bool, error)

	ListCycles(ctx context.Context, htx, orchardID string) ([]Cycle, error)
	AddCycle(ctx context.Context, htx string, cycle Cycle) error // errDuplicate when the orchard already has the code
	SetCycleStatus(ctx context.Context, htx, orchardID, cycleCode, status string) (bool, error)

	ListLighting(ctx context.Context, htx, orchardID string, limit int) ([]LightingLog, error)
	AddLighting(ctx context.Context, htx string, log LightingLog) error
	GetLighting(ctx context.Context, htx, id string) (LightingLog, bool, error) // with the household of its orchard

	Totals(ctx context.Context, htx string) (OrchardTotals, error)
}

const (
	orchardColumns = `o.id::text, o.code, o.name, o.household_id, o.area_m2, o.pillar_count, o.variety, o.planted_year,
COALESCE(o.puc_id::text, ''), COALESCE(g.code, ''), o.vietgap_file_key, o.active`
	orchardFrom = ` FROM orchards o LEFT JOIN growing_area_codes g ON g.htx_code = o.htx_code AND g.id = o.puc_id`

	sqlListOrchards = `SELECT ` + orchardColumns + orchardFrom + ` WHERE o.htx_code = $1 ORDER BY o.code`
	sqlGetOrchard   = `SELECT ` + orchardColumns + orchardFrom + ` WHERE o.htx_code = $1 AND o.code = $2`
	sqlSaveOrchard  = `INSERT INTO orchards (htx_code, code, name, household_id, area_m2, pillar_count, variety, planted_year, puc_id, active)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULLIF($9, '')::uuid, true)
ON CONFLICT (htx_code, code) DO UPDATE SET name = EXCLUDED.name, household_id = EXCLUDED.household_id, area_m2 = EXCLUDED.area_m2,
pillar_count = EXCLUDED.pillar_count, variety = EXCLUDED.variety, planted_year = EXCLUDED.planted_year, puc_id = EXCLUDED.puc_id, active = true`
	sqlDeactivateOrchard = `UPDATE orchards SET active = false WHERE htx_code = $1 AND code = $2`
	sqlSetOrchardVietGAP = `UPDATE orchards SET vietgap_file_key = $3 WHERE htx_code = $1 AND code = $2`

	cycleColumns  = `id::text, orchard_id::text, cycle_code, kind, bloom_on, expected_harvest_on, estimated_kg, status`
	sqlListCycles = `SELECT ` + cycleColumns + ` FROM flowering_cycles WHERE htx_code = $1 AND orchard_id = $2::uuid
ORDER BY bloom_on DESC, cycle_code`
	sqlAddCycle = `INSERT INTO flowering_cycles (htx_code, orchard_id, cycle_code, kind, bloom_on, expected_harvest_on, estimated_kg, status)
VALUES ($1, $2::uuid, $3, $4, $5::date, $6::date, $7, $8)`
	sqlSetCycleStatus = `UPDATE flowering_cycles SET status = $4 WHERE htx_code = $1 AND orchard_id = $2::uuid AND cycle_code = $3`

	sqlListLighting = `SELECT l.id::text, l.orchard_id::text, l.cycle_id::text, c.cycle_code, l.started_on, l.nights, l.pillars_lit,
l.kwh_consumed, l.electricity_cost_vnd, l.advanced_by_htx, l.recorded_by_sub, l.created_at
FROM lighting_logs l JOIN flowering_cycles c ON c.htx_code = l.htx_code AND c.id = l.cycle_id
WHERE l.htx_code = $1 AND l.orchard_id = $2::uuid ORDER BY l.started_on DESC, l.created_at DESC LIMIT $3`
	sqlAddLighting = `INSERT INTO lighting_logs (htx_code, orchard_id, cycle_id, started_on, nights, pillars_lit, kwh_consumed,
electricity_cost_vnd, advanced_by_htx, recorded_by_sub) VALUES ($1, $2::uuid, $3::uuid, $4::date, $5, $6, $7, $8, $9, $10) RETURNING id::text`

	sqlGetLighting = `SELECT l.id::text, l.orchard_id::text, l.started_on, l.kwh_consumed, l.electricity_cost_vnd, l.advanced_by_htx, o.household_id
FROM lighting_logs l JOIN orchards o ON o.htx_code = l.htx_code AND o.id = l.orchard_id WHERE l.htx_code = $1 AND l.id = $2::uuid`

	sqlOrchardTotals = `SELECT (SELECT count(*) FROM orchards WHERE htx_code = $1 AND active),
(SELECT COALESCE(sum(pillar_count), 0) FROM orchards WHERE htx_code = $1 AND active),
(SELECT count(*) FROM flowering_cycles WHERE htx_code = $1 AND status <> 'CLOSED')`
)

var _ = register(sqlListOrchards, sqlGetOrchard, sqlSaveOrchard, sqlDeactivateOrchard, sqlSetOrchardVietGAP,
	sqlListCycles, sqlAddCycle, sqlSetCycleStatus, sqlListLighting, sqlAddLighting, sqlGetLighting, sqlOrchardTotals)

func scanOrchard(row pgx.Row) (Orchard, error) {
	var o Orchard
	err := row.Scan(&o.ID, &o.Code, &o.Name, &o.HouseholdID, &o.AreaM2, &o.PillarCount, &o.Variety, &o.PlantedYear,
		&o.PUCID, &o.PUCCode, &o.VietGAPFileKey, &o.Active)
	return o, err
}

func (s *PgStore) ListOrchards(ctx context.Context, htx string) ([]Orchard, error) {
	rows, err := s.pool.Query(ctx, sqlListOrchards, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Orchard, error) { return scanOrchard(row) })
}

func (s *PgStore) GetOrchard(ctx context.Context, htx, code string) (Orchard, bool, error) {
	o, err := scanOrchard(s.pool.QueryRow(ctx, sqlGetOrchard, htx, code))
	if errors.Is(err, pgx.ErrNoRows) {
		return Orchard{}, false, nil
	}
	return o, err == nil, err
}

func (s *PgStore) SaveOrchard(ctx context.Context, htx string, o Orchard) error {
	_, err := s.pool.Exec(ctx, sqlSaveOrchard, htx, o.Code, o.Name, o.HouseholdID, o.AreaM2, o.PillarCount, o.Variety, o.PlantedYear, o.PUCID)
	return err
}

func (s *PgStore) DeactivateOrchard(ctx context.Context, htx, code string) error {
	_, err := s.pool.Exec(ctx, sqlDeactivateOrchard, htx, code)
	return err
}

func (s *PgStore) SetOrchardVietGAP(ctx context.Context, htx, code, key string) (bool, error) {
	tag, err := s.pool.Exec(ctx, sqlSetOrchardVietGAP, htx, code, key)
	return tag.RowsAffected() == 1, err
}

func (s *PgStore) ListCycles(ctx context.Context, htx, orchardID string) ([]Cycle, error) {
	rows, err := s.pool.Query(ctx, sqlListCycles, htx, orchardID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Cycle, error) {
		var c Cycle
		err := row.Scan(&c.ID, &c.OrchardID, &c.CycleCode, &c.Kind, &c.BloomOn, &c.ExpectedHarvestOn, &c.EstimatedKg, &c.Status)
		return c, err
	})
}

func (s *PgStore) AddCycle(ctx context.Context, htx string, c Cycle) error {
	_, err := s.pool.Exec(ctx, sqlAddCycle, htx, c.OrchardID, c.CycleCode, c.Kind, c.BloomOn.Format(dateLayout),
		c.ExpectedHarvestOn.Format(dateLayout), c.EstimatedKg, c.Status)
	if isUniqueViolation(err) {
		return errDuplicate
	}
	return err
}

func (s *PgStore) SetCycleStatus(ctx context.Context, htx, orchardID, cycleCode, status string) (bool, error) {
	tag, err := s.pool.Exec(ctx, sqlSetCycleStatus, htx, orchardID, cycleCode, status)
	return tag.RowsAffected() == 1, err
}

func (s *PgStore) ListLighting(ctx context.Context, htx, orchardID string, limit int) ([]LightingLog, error) {
	rows, err := s.pool.Query(ctx, sqlListLighting, htx, orchardID, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (LightingLog, error) {
		var l LightingLog
		err := row.Scan(&l.ID, &l.OrchardID, &l.CycleID, &l.CycleCode, &l.StartedOn, &l.Nights, &l.PillarsLit, &l.KWh,
			&l.CostVND, &l.AdvancedByHTX, &l.RecordedBySub, &l.CreatedAt)
		return l, err
	})
}

// AddLighting saves the log and, when the cooperative advanced the electricity, its lighting.advanced event, in one
// transaction (coop-finance follows the advance from it).
func (s *PgStore) AddLighting(ctx context.Context, htx string, l LightingLog) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }() // a no-op once committed
	err = tx.QueryRow(ctx, sqlAddLighting, htx, l.OrchardID, l.CycleID, l.StartedOn.Format(dateLayout), l.Nights, l.PillarsLit,
		l.KWh, l.CostVND, l.AdvancedByHTX, l.RecordedBySub).Scan(&l.ID)
	if err != nil {
		return err
	}
	if l.AdvancedByHTX {
		if err := enqueueEvent(ctx, tx, htx, topicLightingAdvanced, "lighting:"+l.ID+":advanced", lightingAdvancedPayload(l)); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

// GetLighting reads one log with the household of its orchard (the log has none of its own).
func (s *PgStore) GetLighting(ctx context.Context, htx, id string) (LightingLog, bool, error) {
	var l LightingLog
	err := s.pool.QueryRow(ctx, sqlGetLighting, htx, id).Scan(&l.ID, &l.OrchardID, &l.StartedOn, &l.KWh, &l.CostVND, &l.AdvancedByHTX, &l.HouseholdID)
	if errors.Is(err, pgx.ErrNoRows) {
		return LightingLog{}, false, nil
	}
	return l, err == nil, err
}

func (s *PgStore) Totals(ctx context.Context, htx string) (OrchardTotals, error) {
	var t OrchardTotals
	err := s.pool.QueryRow(ctx, sqlOrchardTotals, htx).Scan(&t.Orchards, &t.Pillars, &t.OpenCycles)
	return t, err
}
