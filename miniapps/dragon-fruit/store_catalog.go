// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// Market is one export market of a cooperative and what it asks of a lot.
type Market struct {
	Code        string
	NameVI      string
	RequiresPUC bool // every orchard of a lot needs a growing-area code valid for this market
	RequiresPHC bool // the packing facility needs a code valid for this market
	Active      bool
}

// GrowingArea is a growing-area code (PUC), valid for its markets from ValidFrom to ValidTo, both days included.
type GrowingArea struct {
	ID             string
	Code           string
	AllowedMarkets []string
	ValidFrom      time.Time
	ValidTo        time.Time
	CertFileKey    string
}

// Facility is a packing facility code (PHC).
type Facility struct {
	ID             string
	Code           string
	Name           string
	AllowedMarkets []string
	ValidTo        time.Time
	CertFileKey    string
}

// CatalogStore keeps the markets and the two kinds of export codes.
type CatalogStore interface {
	ListMarkets(ctx context.Context, htx string) ([]Market, error)
	SaveMarket(ctx context.Context, htx string, market Market) error // creates or changes the market of that code

	ListGrowingAreas(ctx context.Context, htx string) ([]GrowingArea, error)
	GetGrowingArea(ctx context.Context, htx, code string) (GrowingArea, bool, error)
	SaveGrowingArea(ctx context.Context, htx string, area GrowingArea) error // creates or changes; the certificate stays
	SetGrowingAreaCert(ctx context.Context, htx, code, key string) (bool, error)

	ListFacilities(ctx context.Context, htx string) ([]Facility, error)
	GetFacility(ctx context.Context, htx, code string) (Facility, bool, error)
	SaveFacility(ctx context.Context, htx string, facility Facility) error
	SetFacilityCert(ctx context.Context, htx, code, key string) (bool, error)
}

const (
	sqlListMarkets = `SELECT code, name_vi, requires_puc, requires_phc, active FROM export_markets WHERE htx_code = $1 ORDER BY code`
	sqlSaveMarket  = `INSERT INTO export_markets (htx_code, code, name_vi, requires_puc, requires_phc, active) VALUES ($1, $2, $3, $4, $5, $6)
ON CONFLICT (htx_code, code) DO UPDATE SET name_vi = EXCLUDED.name_vi, requires_puc = EXCLUDED.requires_puc,
requires_phc = EXCLUDED.requires_phc, active = EXCLUDED.active`

	growingAreaColumns  = `id::text, code, allowed_markets, valid_from, valid_to, cert_file_key`
	sqlListGrowingAreas = `SELECT ` + growingAreaColumns + ` FROM growing_area_codes WHERE htx_code = $1 ORDER BY code`
	sqlGetGrowingArea   = `SELECT ` + growingAreaColumns + ` FROM growing_area_codes WHERE htx_code = $1 AND code = $2`
	sqlSaveGrowingArea  = `INSERT INTO growing_area_codes (htx_code, code, allowed_markets, valid_from, valid_to) VALUES ($1, $2, $3, $4::date, $5::date)
ON CONFLICT (htx_code, code) DO UPDATE SET allowed_markets = EXCLUDED.allowed_markets, valid_from = EXCLUDED.valid_from, valid_to = EXCLUDED.valid_to`
	sqlSetGrowingAreaCert = `UPDATE growing_area_codes SET cert_file_key = $3 WHERE htx_code = $1 AND code = $2`

	facilityColumns   = `id::text, code, name, allowed_markets, valid_to, cert_file_key`
	sqlListFacilities = `SELECT ` + facilityColumns + ` FROM packing_facilities WHERE htx_code = $1 ORDER BY code`
	sqlGetFacility    = `SELECT ` + facilityColumns + ` FROM packing_facilities WHERE htx_code = $1 AND code = $2`
	sqlSaveFacility   = `INSERT INTO packing_facilities (htx_code, code, name, allowed_markets, valid_to) VALUES ($1, $2, $3, $4, $5::date)
ON CONFLICT (htx_code, code) DO UPDATE SET name = EXCLUDED.name, allowed_markets = EXCLUDED.allowed_markets, valid_to = EXCLUDED.valid_to`
	sqlSetFacilityCert = `UPDATE packing_facilities SET cert_file_key = $3 WHERE htx_code = $1 AND code = $2`
)

var _ = register(sqlListMarkets, sqlSaveMarket, sqlListGrowingAreas, sqlGetGrowingArea, sqlSaveGrowingArea, sqlSetGrowingAreaCert,
	sqlListFacilities, sqlGetFacility, sqlSaveFacility, sqlSetFacilityCert)

func (s *PgStore) ListMarkets(ctx context.Context, htx string) ([]Market, error) {
	rows, err := s.pool.Query(ctx, sqlListMarkets, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Market, error) {
		var m Market
		err := row.Scan(&m.Code, &m.NameVI, &m.RequiresPUC, &m.RequiresPHC, &m.Active)
		return m, err
	})
}

func (s *PgStore) SaveMarket(ctx context.Context, htx string, m Market) error {
	_, err := s.pool.Exec(ctx, sqlSaveMarket, htx, m.Code, m.NameVI, m.RequiresPUC, m.RequiresPHC, m.Active)
	return err
}

func scanGrowingArea(row pgx.Row) (GrowingArea, error) {
	var a GrowingArea
	err := row.Scan(&a.ID, &a.Code, &a.AllowedMarkets, &a.ValidFrom, &a.ValidTo, &a.CertFileKey)
	return a, err
}

func (s *PgStore) ListGrowingAreas(ctx context.Context, htx string) ([]GrowingArea, error) {
	rows, err := s.pool.Query(ctx, sqlListGrowingAreas, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (GrowingArea, error) { return scanGrowingArea(row) })
}

func (s *PgStore) GetGrowingArea(ctx context.Context, htx, code string) (GrowingArea, bool, error) {
	a, err := scanGrowingArea(s.pool.QueryRow(ctx, sqlGetGrowingArea, htx, code))
	if errors.Is(err, pgx.ErrNoRows) {
		return GrowingArea{}, false, nil
	}
	return a, err == nil, err
}

func (s *PgStore) SaveGrowingArea(ctx context.Context, htx string, a GrowingArea) error {
	_, err := s.pool.Exec(ctx, sqlSaveGrowingArea, htx, a.Code, nonNil(a.AllowedMarkets), a.ValidFrom.Format(dateLayout), a.ValidTo.Format(dateLayout))
	return err
}

func (s *PgStore) SetGrowingAreaCert(ctx context.Context, htx, code, key string) (bool, error) {
	tag, err := s.pool.Exec(ctx, sqlSetGrowingAreaCert, htx, code, key)
	return tag.RowsAffected() == 1, err
}

func scanFacility(row pgx.Row) (Facility, error) {
	var f Facility
	err := row.Scan(&f.ID, &f.Code, &f.Name, &f.AllowedMarkets, &f.ValidTo, &f.CertFileKey)
	return f, err
}

func (s *PgStore) ListFacilities(ctx context.Context, htx string) ([]Facility, error) {
	rows, err := s.pool.Query(ctx, sqlListFacilities, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Facility, error) { return scanFacility(row) })
}

func (s *PgStore) GetFacility(ctx context.Context, htx, code string) (Facility, bool, error) {
	f, err := scanFacility(s.pool.QueryRow(ctx, sqlGetFacility, htx, code))
	if errors.Is(err, pgx.ErrNoRows) {
		return Facility{}, false, nil
	}
	return f, err == nil, err
}

func (s *PgStore) SaveFacility(ctx context.Context, htx string, f Facility) error {
	_, err := s.pool.Exec(ctx, sqlSaveFacility, htx, f.Code, f.Name, nonNil(f.AllowedMarkets), f.ValidTo.Format(dateLayout))
	return err
}

func (s *PgStore) SetFacilityCert(ctx context.Context, htx, code, key string) (bool, error) {
	tag, err := s.pool.Exec(ctx, sqlSetFacilityCert, htx, code, key)
	return tag.RowsAffected() == 1, err
}

// nonNil turns a nil list into an empty one: pgx sends nil as NULL, and the market columns are NOT NULL.
func nonNil(list []string) []string {
	if list == nil {
		return []string{}
	}
	return list
}
