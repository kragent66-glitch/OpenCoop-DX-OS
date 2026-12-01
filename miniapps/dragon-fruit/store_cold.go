// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// ColdRoom is one cold room of the cooperative; its code is also the asset code of the core.
type ColdRoom struct {
	Code     string
	Name     string
	MinTempC float64
	MaxTempC float64
	Active   bool
}

// HarvestSoon is a cycle not closed whose expected harvest falls in the next days.
type HarvestSoon struct {
	OrchardID         string
	OrchardCode       string
	CycleCode         string
	ExpectedHarvestOn time.Time
}

// ExpiringCode is a growing-area code (puc) or packing facility code (phc) whose validity ends soon.
type ExpiringCode struct {
	Kind    string // puc or phc
	Code    string
	ValidTo time.Time
}

// ColdStore keeps the cold rooms and what the worker reads and remembers.
type ColdStore interface {
	ListColdRooms(ctx context.Context, htx string) ([]ColdRoom, error)
	GetColdRoom(ctx context.Context, htx, code string) (ColdRoom, bool, error)
	SaveColdRoom(ctx context.Context, htx string, room ColdRoom) error // creates, changes, or brings back a stopped room
	DeactivateColdRoom(ctx context.Context, htx, code string) error

	// ClaimAlert records that the alert of key was suggested on day; false when it already was.
	ClaimAlert(ctx context.Context, htx, key string, day time.Time) (bool, error)
	HarvestSoon(ctx context.Context, htx string, from, to time.Time) ([]HarvestSoon, error)
	SprayFacts(ctx context.Context, htx, orchardID, market string, harvestOn time.Time) ([]SprayFact, error)
	ExpiringCodes(ctx context.Context, htx string, from, to time.Time) ([]ExpiringCode, error)
	HasData(ctx context.Context, htx string) (bool, error)
}

const (
	coldRoomColumns  = `code, name, min_temp_c, max_temp_c, active`
	sqlListColdRooms = `SELECT ` + coldRoomColumns + ` FROM cold_rooms WHERE htx_code = $1 ORDER BY code`
	sqlGetColdRoom   = `SELECT ` + coldRoomColumns + ` FROM cold_rooms WHERE htx_code = $1 AND code = $2`
	sqlSaveColdRoom  = `INSERT INTO cold_rooms (htx_code, code, name, min_temp_c, max_temp_c, active) VALUES ($1, $2, $3, $4, $5, true)
ON CONFLICT (htx_code, code) DO UPDATE SET name = EXCLUDED.name, min_temp_c = EXCLUDED.min_temp_c, max_temp_c = EXCLUDED.max_temp_c, active = true`
	sqlDeactivateColdRoom = `UPDATE cold_rooms SET active = false WHERE htx_code = $1 AND code = $2`
	sqlClaimAlert         = `INSERT INTO watch_alerts (htx_code, alert_key, alert_day) VALUES ($1, $2, $3::date) ON CONFLICT DO NOTHING`
	sqlHarvestSoon        = `SELECT o.id::text, o.code, c.cycle_code, c.expected_harvest_on
FROM flowering_cycles c JOIN orchards o ON o.htx_code = c.htx_code AND o.id = c.orchard_id
WHERE c.htx_code = $1 AND c.status <> 'CLOSED' AND o.active AND c.expected_harvest_on >= $2::date AND c.expected_harvest_on <= $3::date
ORDER BY c.expected_harvest_on, o.code`
	sqlExpiringCodes = `SELECT 'puc', code, valid_to FROM growing_area_codes WHERE htx_code = $1 AND valid_to >= $2::date AND valid_to <= $3::date
UNION ALL SELECT 'phc', code, valid_to FROM packing_facilities WHERE htx_code = $1 AND valid_to >= $2::date AND valid_to <= $3::date
ORDER BY 3, 2`
	sqlHasData = `SELECT EXISTS (SELECT 1 FROM orchards WHERE htx_code = $1) OR EXISTS (SELECT 1 FROM export_markets WHERE htx_code = $1)`
)

var _ = register(sqlListColdRooms, sqlGetColdRoom, sqlSaveColdRoom, sqlDeactivateColdRoom, sqlClaimAlert, sqlHarvestSoon,
	sqlExpiringCodes, sqlHasData)

func scanColdRoom(row pgx.Row) (ColdRoom, error) {
	var c ColdRoom
	err := row.Scan(&c.Code, &c.Name, &c.MinTempC, &c.MaxTempC, &c.Active)
	return c, err
}

func (s *PgStore) ListColdRooms(ctx context.Context, htx string) ([]ColdRoom, error) {
	rows, err := s.pool.Query(ctx, sqlListColdRooms, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (ColdRoom, error) { return scanColdRoom(row) })
}

func (s *PgStore) GetColdRoom(ctx context.Context, htx, code string) (ColdRoom, bool, error) {
	c, err := scanColdRoom(s.pool.QueryRow(ctx, sqlGetColdRoom, htx, code))
	if errors.Is(err, pgx.ErrNoRows) {
		return ColdRoom{}, false, nil
	}
	return c, err == nil, err
}

func (s *PgStore) SaveColdRoom(ctx context.Context, htx string, c ColdRoom) error {
	_, err := s.pool.Exec(ctx, sqlSaveColdRoom, htx, c.Code, c.Name, c.MinTempC, c.MaxTempC)
	return err
}

func (s *PgStore) DeactivateColdRoom(ctx context.Context, htx, code string) error {
	_, err := s.pool.Exec(ctx, sqlDeactivateColdRoom, htx, code)
	return err
}

func (s *PgStore) ClaimAlert(ctx context.Context, htx, key string, day time.Time) (bool, error) {
	tag, err := s.pool.Exec(ctx, sqlClaimAlert, htx, key, day.Format(dateLayout))
	return tag.RowsAffected() == 1, err
}

func (s *PgStore) HarvestSoon(ctx context.Context, htx string, from, to time.Time) ([]HarvestSoon, error) {
	rows, err := s.pool.Query(ctx, sqlHarvestSoon, htx, from.Format(dateLayout), to.Format(dateLayout))
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[HarvestSoon])
}

// SprayFacts reads the sprays the PHI gate would read for a harvest on harvestOn, outside a ticket's transaction: the
// worker only announces, the gate decides again when the fruit is weighed.
func (s *PgStore) SprayFacts(ctx context.Context, htx, orchardID, market string, harvestOn time.Time) ([]SprayFact, error) {
	rows, err := s.pool.Query(ctx, sqlSprayFacts, htx, orchardID, market, harvestOn.Format(dateLayout))
	if err != nil {
		return nil, err
	}
	return collectSprayFacts(rows)
}

func (s *PgStore) ExpiringCodes(ctx context.Context, htx string, from, to time.Time) ([]ExpiringCode, error) {
	rows, err := s.pool.Query(ctx, sqlExpiringCodes, htx, from.Format(dateLayout), to.Format(dateLayout))
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[ExpiringCode])
}

func (s *PgStore) HasData(ctx context.Context, htx string) (bool, error) {
	var has bool
	err := s.pool.QueryRow(ctx, sqlHasData, htx).Scan(&has)
	return has, err
}
