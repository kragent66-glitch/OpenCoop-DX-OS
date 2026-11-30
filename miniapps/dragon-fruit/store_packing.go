// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Settings are the cooperative's own settings; a cooperative that saved none gets the defaults.
type Settings struct {
	ShrinkageThresholdPct float64
}

// Batch is one packing batch: tickets of one market packed into boxes at one facility.
type Batch struct {
	ID              string
	FacilityID      string // "" when the batch names no facility
	FacilityCode    string
	Market          string
	PackedOn        time.Time
	KgIn            float64
	KgOut           float64
	BoxCount        int
	BoxSpec         string
	ShrinkagePct    float64
	ShrinkageReason string
	CreatedBySub    string
	CreatedAt       time.Time
	TicketCount     int
	LotCode         string // the lot made of the batch, or ""
}

// ExportLot is the lot of one batch, with the codes it was shipped with.
type ExportLot struct {
	ID           string
	LotCode      string
	BatchID      string
	Market       string
	PUCCodes     []string
	PHCCode      string
	ColdRoomCode string
	QRToken      string
	CreatedBySub string
	CreatedAt    time.Time
	PackedOn     time.Time // read with the lot, from its batch
	KgOut        float64
	BoxCount     int
	BoxSpec      string
}

// TraceSpray is one spray shown on the public page: the product and its active ingredient, never who sprayed.
type TraceSpray struct {
	Pesticide  string
	Ingredient string
	SprayedOn  time.Time
	PHIDays    *int // the interval for the lot's market
}

// TraceCycle is one flowering cycle of the lot's fruit.
type TraceCycle struct {
	Kind    string
	BloomOn time.Time
}

// TraceCode is one export code of the lot and whether a certificate scan is on file.
type TraceCode struct {
	Code    string
	HasCert bool
}

// TraceData is everything the public page shows about a lot. It holds no household, no person and no price.
type TraceData struct {
	Lot             ExportLot
	HarvestFrom     time.Time
	HarvestTo       time.Time
	Orchards        int
	VietGAPOrchards int
	Cycles          []TraceCycle
	Sprays          []TraceSpray
	PUCs            []TraceCode
	Facility        TraceCode
}

// errTicketPacked: a ticket in a batch cannot change (the trigger of the table says so too).
var errTicketPacked = errors.New("the ticket is in a packing batch")

// traceSprayDays is how far before the first harvest of a lot the public page lists sprays.
const traceSprayDays = 120

// PackingStore keeps the settings, the batches and the lots.
type PackingStore interface {
	GetSettings(ctx context.Context, htx string) (Settings, error)
	SaveSettings(ctx context.Context, htx string, settings Settings) error

	OpenTickets(ctx context.Context, htx string, limit int) ([]Ticket, error) // live tickets in no batch yet
	// CreateBatch locks the tickets named, reads which are already packed and the settings, and saves the batch the
	// gate returns, with its tickets, in one transaction. A refusal of gate comes back unchanged and nothing is saved.
	CreateBatch(ctx context.Context, htx string, ticketIDs []string, gate func([]Ticket, map[string]bool, Settings) (Batch, error)) (Batch, error)
	ListBatches(ctx context.Context, htx string, limit int) ([]Batch, error)

	// CreateLot locks the batch, reads the facts, saves the lot when gate accepts them (numbering it in the same
	// transaction), and calls record with it before the commit: when record fails nothing is saved.
	CreateLot(ctx context.Context, htx string, lot ExportLot, gate func(LotFacts) error, record func(ExportLot) error) (ExportLot, error)
	ListLots(ctx context.Context, htx string, limit int) ([]ExportLot, error)
	GetLot(ctx context.Context, htx, lotCode string) (ExportLot, bool, error)
	GetLotByToken(ctx context.Context, htx, token string) (ExportLot, bool, error)
	Trace(ctx context.Context, htx string, lot ExportLot) (TraceData, error)
}

const (
	sqlGetSettings  = `SELECT shrinkage_threshold_pct::float8 FROM htx_settings WHERE htx_code = $1`
	sqlSaveSettings = `INSERT INTO htx_settings (htx_code, shrinkage_threshold_pct) VALUES ($1, $2)
ON CONFLICT (htx_code) DO UPDATE SET shrinkage_threshold_pct = EXCLUDED.shrinkage_threshold_pct, updated_at = now()`

	sqlOpenTickets = `SELECT ` + ticketColumns + ticketFrom + ` WHERE t.htx_code = $1 AND NOT t.voided
AND NOT EXISTS (SELECT 1 FROM batch_tickets b WHERE b.htx_code = t.htx_code AND b.ticket_id = t.id)
ORDER BY t.market_code, t.harvested_on, t.created_at LIMIT $2`
	sqlLockTickets = `SELECT ` + ticketColumns + ticketFrom + ` WHERE t.htx_code = $1 AND t.id = ANY($2::uuid[]) FOR UPDATE OF t`
	sqlPackedAmong = `SELECT ticket_id::text FROM batch_tickets WHERE htx_code = $1 AND ticket_id = ANY($2::uuid[])`
	sqlInsertBatch = `INSERT INTO packing_batches (htx_code, facility_id, market_code, packed_on, kg_in, kg_out, box_count, box_spec,
shrinkage_pct, shrinkage_reason, created_by_sub) VALUES ($1, NULLIF($2, '')::uuid, $3, $4::date, $5, $6, $7, $8, $9, $10, $11)
RETURNING id::text, created_at`
	sqlInsertBatchTicket = `INSERT INTO batch_tickets (htx_code, batch_id, ticket_id) VALUES ($1, $2::uuid, $3::uuid)`
	sqlListBatches       = `SELECT b.id::text, COALESCE(b.facility_id::text, ''), COALESCE(f.code, ''), b.market_code, b.packed_on, b.kg_in, b.kg_out,
b.box_count, b.box_spec, b.shrinkage_pct, b.shrinkage_reason, b.created_by_sub, b.created_at,
(SELECT count(*) FROM batch_tickets x WHERE x.htx_code = b.htx_code AND x.batch_id = b.id),
COALESCE((SELECT l.lot_code FROM export_lots l WHERE l.htx_code = b.htx_code AND l.batch_id = b.id), '')
FROM packing_batches b LEFT JOIN packing_facilities f ON f.htx_code = b.htx_code AND f.id = b.facility_id
WHERE b.htx_code = $1 ORDER BY b.packed_on DESC, b.created_at DESC LIMIT $2`

	sqlLockBatch = `SELECT b.market_code, COALESCE(b.facility_id::text, ''), b.kg_out, b.packed_on,
EXISTS (SELECT 1 FROM export_lots l WHERE l.htx_code = b.htx_code AND l.batch_id = b.id)
FROM packing_batches b WHERE b.htx_code = $1 AND b.id = $2::uuid FOR UPDATE`
	sqlLotMarket   = `SELECT code, name_vi, requires_puc, requires_phc, active FROM export_markets WHERE htx_code = $1 AND code = $2`
	sqlLotOrchards = `SELECT DISTINCT o.code, COALESCE(g.id::text, ''), COALESCE(g.code, ''), COALESCE(g.allowed_markets, '{}'),
COALESCE(g.valid_from, '1970-01-01'::date), COALESCE(g.valid_to, '1970-01-01'::date)
FROM batch_tickets b JOIN intake_tickets t ON t.htx_code = b.htx_code AND t.id = b.ticket_id
JOIN orchards o ON o.htx_code = t.htx_code AND o.id = t.orchard_id
LEFT JOIN growing_area_codes g ON g.htx_code = o.htx_code AND g.id = o.puc_id
WHERE b.htx_code = $1 AND b.batch_id = $2::uuid ORDER BY o.code`
	sqlLotFacility = `SELECT id::text, code, name, allowed_markets, valid_to, cert_file_key FROM packing_facilities WHERE htx_code = $1 AND id = $2::uuid`
	sqlNextLotSeq  = `INSERT INTO lot_day_counters (htx_code, lot_day, last_seq) VALUES ($1, $2::date, 1)
ON CONFLICT (htx_code, lot_day) DO UPDATE SET last_seq = lot_day_counters.last_seq + 1 RETURNING last_seq`
	sqlInsertLot = `INSERT INTO export_lots (htx_code, lot_code, batch_id, market_code, puc_codes_snapshot, phc_code_snapshot, cold_room_code,
qr_token, created_by_sub) VALUES ($1, $2, $3::uuid, $4, $5, $6, $7, $8, $9) RETURNING id::text, created_at`

	lotColumns = `l.id::text, l.lot_code, l.batch_id::text, l.market_code, l.puc_codes_snapshot, l.phc_code_snapshot, l.cold_room_code,
l.qr_token, l.created_by_sub, l.created_at, b.packed_on, b.kg_out, b.box_count, b.box_spec`
	lotFrom          = ` FROM export_lots l JOIN packing_batches b ON b.htx_code = l.htx_code AND b.id = l.batch_id`
	sqlListLots      = `SELECT ` + lotColumns + lotFrom + ` WHERE l.htx_code = $1 ORDER BY l.created_at DESC LIMIT $2`
	sqlGetLot        = `SELECT ` + lotColumns + lotFrom + ` WHERE l.htx_code = $1 AND l.lot_code = $2`
	sqlGetLotByToken = `SELECT ` + lotColumns + lotFrom + ` WHERE l.htx_code = $1 AND l.qr_token = $2`

	sqlTraceHarvest = `SELECT min(t.harvested_on), max(t.harvested_on), count(DISTINCT t.orchard_id),
count(DISTINCT t.orchard_id) FILTER (WHERE o.vietgap_file_key <> '')
FROM batch_tickets b JOIN intake_tickets t ON t.htx_code = b.htx_code AND t.id = b.ticket_id
JOIN orchards o ON o.htx_code = t.htx_code AND o.id = t.orchard_id
WHERE b.htx_code = $1 AND b.batch_id = $2::uuid`
	sqlTraceCycles = `SELECT DISTINCT c.kind, c.bloom_on
FROM batch_tickets b JOIN intake_tickets t ON t.htx_code = b.htx_code AND t.id = b.ticket_id
JOIN flowering_cycles c ON c.htx_code = t.htx_code AND c.id = t.cycle_id
WHERE b.htx_code = $1 AND b.batch_id = $2::uuid ORDER BY c.bloom_on`
	// The sprays of the lot's orchards: products and dates only, the lines no correction replaces.
	sqlTraceSprays = `SELECT DISTINCT p.name, p.active_ingredient, l.performed_on, m.phi_days
FROM cultivation_logs l
JOIN pesticide_items p ON p.htx_code = l.htx_code AND p.id = l.pesticide_id
LEFT JOIN pesticide_market_phis m ON m.htx_code = l.htx_code AND m.pesticide_id = l.pesticide_id AND m.market_code = $3
WHERE l.htx_code = $1 AND l.activity = 'SPRAY' AND l.performed_on >= $4::date AND l.performed_on <= $5::date
AND l.orchard_id IN (SELECT t.orchard_id FROM batch_tickets b JOIN intake_tickets t ON t.htx_code = b.htx_code AND t.id = b.ticket_id
WHERE b.htx_code = $1 AND b.batch_id = $2::uuid)
AND NOT EXISTS (SELECT 1 FROM cultivation_logs c WHERE c.htx_code = l.htx_code AND c.corrects_id = l.id)
ORDER BY l.performed_on, p.name`
	sqlTracePUCs     = `SELECT code, cert_file_key <> '' FROM growing_area_codes WHERE htx_code = $1 AND code = ANY($2) ORDER BY code`
	sqlTraceFacility = `SELECT cert_file_key <> '' FROM packing_facilities WHERE htx_code = $1 AND code = $2`
)

var _ = register(sqlGetSettings, sqlSaveSettings, sqlOpenTickets, sqlLockTickets, sqlPackedAmong, sqlInsertBatch, sqlInsertBatchTicket,
	sqlListBatches, sqlLockBatch, sqlLotMarket, sqlLotOrchards, sqlLotFacility, sqlNextLotSeq, sqlInsertLot, sqlListLots, sqlGetLot,
	sqlGetLotByToken, sqlTraceHarvest, sqlTraceCycles, sqlTraceSprays, sqlTracePUCs, sqlTraceFacility)

// isRaised reports a RAISE EXCEPTION of the plugin's own triggers (SQLSTATE P0001).
func isRaised(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "P0001"
}

func (s *PgStore) GetSettings(ctx context.Context, htx string) (Settings, error) {
	settings := Settings{ShrinkageThresholdPct: defaultShrinkagePct}
	err := s.pool.QueryRow(ctx, sqlGetSettings, htx).Scan(&settings.ShrinkageThresholdPct)
	if errors.Is(err, pgx.ErrNoRows) {
		return settings, nil
	}
	return settings, err
}

func (s *PgStore) SaveSettings(ctx context.Context, htx string, settings Settings) error {
	_, err := s.pool.Exec(ctx, sqlSaveSettings, htx, settings.ShrinkageThresholdPct)
	return err
}

func collectTickets(rows pgx.Rows) ([]Ticket, error) {
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Ticket, error) { return scanTicket(row) })
}

func (s *PgStore) OpenTickets(ctx context.Context, htx string, limit int) ([]Ticket, error) {
	rows, err := s.pool.Query(ctx, sqlOpenTickets, htx, limit)
	if err != nil {
		return nil, err
	}
	return collectTickets(rows)
}

func (s *PgStore) CreateBatch(ctx context.Context, htx string, ids []string, gate func([]Ticket, map[string]bool, Settings) (Batch, error)) (Batch, error) {
	settings, err := s.GetSettings(ctx, htx)
	if err != nil {
		return Batch{}, err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Batch{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	rows, err := tx.Query(ctx, sqlLockTickets, htx, ids)
	if err != nil {
		return Batch{}, err
	}
	tickets, err := collectTickets(rows)
	if err != nil {
		return Batch{}, err
	}
	if len(tickets) != len(ids) {
		return Batch{}, errNotFound
	}
	rows, err = tx.Query(ctx, sqlPackedAmong, htx, ids)
	if err != nil {
		return Batch{}, err
	}
	packedIDs, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return Batch{}, err
	}
	packed := make(map[string]bool, len(packedIDs))
	for _, id := range packedIDs {
		packed[id] = true
	}
	b, err := gate(tickets, packed, settings)
	if err != nil {
		return Batch{}, err
	}
	err = tx.QueryRow(ctx, sqlInsertBatch, htx, b.FacilityID, b.Market, b.PackedOn.Format(dateLayout), b.KgIn, b.KgOut, b.BoxCount, b.BoxSpec,
		b.ShrinkagePct, b.ShrinkageReason, b.CreatedBySub).Scan(&b.ID, &b.CreatedAt)
	if err != nil {
		return Batch{}, err
	}
	for _, id := range ids {
		if _, err := tx.Exec(ctx, sqlInsertBatchTicket, htx, b.ID, id); err != nil {
			if isUniqueViolation(err) {
				return Batch{}, errTicketPacked
			}
			return Batch{}, err
		}
	}
	b.TicketCount = len(ids)
	return b, tx.Commit(ctx)
}

func (s *PgStore) ListBatches(ctx context.Context, htx string, limit int) ([]Batch, error) {
	rows, err := s.pool.Query(ctx, sqlListBatches, htx, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Batch, error) {
		var b Batch
		err := row.Scan(&b.ID, &b.FacilityID, &b.FacilityCode, &b.Market, &b.PackedOn, &b.KgIn, &b.KgOut, &b.BoxCount, &b.BoxSpec,
			&b.ShrinkagePct, &b.ShrinkageReason, &b.CreatedBySub, &b.CreatedAt, &b.TicketCount, &b.LotCode)
		return b, err
	})
}

// lotFacts reads what the PUC & PHC gate judges, inside the transaction that holds the batch.
func lotFacts(ctx context.Context, tx pgx.Tx, htx, batchID string) (LotFacts, string, error) {
	var facts LotFacts
	var marketCode, facilityID string
	err := tx.QueryRow(ctx, sqlLockBatch, htx, batchID).Scan(&marketCode, &facilityID, &facts.KgOut, &facts.PackedOn, &facts.Lotted)
	if errors.Is(err, pgx.ErrNoRows) {
		return facts, "", errNotFound
	}
	if err != nil {
		return facts, "", err
	}
	m := &facts.Market
	if err := tx.QueryRow(ctx, sqlLotMarket, htx, marketCode).Scan(&m.Code, &m.NameVI, &m.RequiresPUC, &m.RequiresPHC, &m.Active); err != nil {
		return facts, "", err
	}
	rows, err := tx.Query(ctx, sqlLotOrchards, htx, batchID)
	if err != nil {
		return facts, "", err
	}
	facts.Orchards, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (LotOrchard, error) {
		var o LotOrchard
		var a GrowingArea
		err := row.Scan(&o.Code, &a.ID, &a.Code, &a.AllowedMarkets, &a.ValidFrom, &a.ValidTo)
		if a.ID != "" {
			o.PUC = &a
		}
		return o, err
	})
	if err != nil {
		return facts, "", err
	}
	if facilityID != "" {
		f, err := scanFacility(tx.QueryRow(ctx, sqlLotFacility, htx, facilityID))
		if err != nil {
			return facts, "", err
		}
		facts.Facility = &f
	}
	return facts, marketCode, nil
}

func (s *PgStore) CreateLot(ctx context.Context, htx string, lot ExportLot, gate func(LotFacts) error, record func(ExportLot) error) (ExportLot, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return ExportLot{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	facts, market, err := lotFacts(ctx, tx, htx, lot.BatchID)
	if err != nil {
		return ExportLot{}, err
	}
	if err := gate(facts); err != nil {
		return ExportLot{}, err
	}
	day := vietnamDay(lot.CreatedAt)
	var seq int
	if err := tx.QueryRow(ctx, sqlNextLotSeq, htx, day.Format(dateLayout)).Scan(&seq); err != nil {
		return ExportLot{}, err
	}
	lot.LotCode, lot.Market = LotCode(htx, day, seq), market
	lot.PUCCodes, lot.PHCCode = snapshotCodes(facts)
	lot.PackedOn, lot.KgOut = facts.PackedOn, facts.KgOut
	err = tx.QueryRow(ctx, sqlInsertLot, htx, lot.LotCode, lot.BatchID, lot.Market, nonNil(lot.PUCCodes), lot.PHCCode, lot.ColdRoomCode,
		lot.QRToken, lot.CreatedBySub).Scan(&lot.ID, &lot.CreatedAt)
	if isUniqueViolation(err) {
		return ExportLot{}, &GateError{Status: 409, Reason: "lotted", Message: "Mẻ này đã có lô xuất."}
	}
	if err != nil {
		return ExportLot{}, err
	}
	if err := record(lot); err != nil {
		return ExportLot{}, err
	}
	return lot, tx.Commit(ctx)
}

// snapshotCodes are the distinct growing-area codes of the lot's orchards and the facility code, as the lot keeps them.
func snapshotCodes(facts LotFacts) ([]string, string) {
	seen := map[string]bool{}
	codes := []string{}
	for _, o := range facts.Orchards {
		if o.PUC != nil && !seen[o.PUC.Code] {
			seen[o.PUC.Code] = true
			codes = append(codes, o.PUC.Code)
		}
	}
	phc := ""
	if facts.Facility != nil {
		phc = facts.Facility.Code
	}
	return codes, phc
}

func scanLot(row pgx.Row) (ExportLot, error) {
	var l ExportLot
	err := row.Scan(&l.ID, &l.LotCode, &l.BatchID, &l.Market, &l.PUCCodes, &l.PHCCode, &l.ColdRoomCode, &l.QRToken, &l.CreatedBySub,
		&l.CreatedAt, &l.PackedOn, &l.KgOut, &l.BoxCount, &l.BoxSpec)
	return l, err
}

func (s *PgStore) ListLots(ctx context.Context, htx string, limit int) ([]ExportLot, error) {
	rows, err := s.pool.Query(ctx, sqlListLots, htx, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (ExportLot, error) { return scanLot(row) })
}

func (s *PgStore) getLot(ctx context.Context, sql, htx, key string) (ExportLot, bool, error) {
	l, err := scanLot(s.pool.QueryRow(ctx, sql, htx, key))
	if errors.Is(err, pgx.ErrNoRows) {
		return ExportLot{}, false, nil
	}
	return l, err == nil, err
}

func (s *PgStore) GetLot(ctx context.Context, htx, code string) (ExportLot, bool, error) {
	return s.getLot(ctx, sqlGetLot, htx, code)
}

func (s *PgStore) GetLotByToken(ctx context.Context, htx, token string) (ExportLot, bool, error) {
	return s.getLot(ctx, sqlGetLotByToken, htx, token)
}

func (s *PgStore) Trace(ctx context.Context, htx string, lot ExportLot) (TraceData, error) {
	data := TraceData{Lot: lot}
	var from, to *time.Time
	err := s.pool.QueryRow(ctx, sqlTraceHarvest, htx, lot.BatchID).Scan(&from, &to, &data.Orchards, &data.VietGAPOrchards)
	if err != nil {
		return data, err
	}
	if from == nil || to == nil {
		return data, nil // a batch always has tickets; nothing more to read otherwise
	}
	data.HarvestFrom, data.HarvestTo = *from, *to
	rows, err := s.pool.Query(ctx, sqlTraceCycles, htx, lot.BatchID)
	if err != nil {
		return data, err
	}
	if data.Cycles, err = pgx.CollectRows(rows, pgx.RowToStructByPos[TraceCycle]); err != nil {
		return data, err
	}
	rows, err = s.pool.Query(ctx, sqlTraceSprays, htx, lot.BatchID, lot.Market,
		from.AddDate(0, 0, -traceSprayDays).Format(dateLayout), to.Format(dateLayout))
	if err != nil {
		return data, err
	}
	data.Sprays, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (TraceSpray, error) {
		var sp TraceSpray
		var days *int32
		err := row.Scan(&sp.Pesticide, &sp.Ingredient, &sp.SprayedOn, &days)
		if days != nil {
			d := int(*days)
			sp.PHIDays = &d
		}
		return sp, err
	})
	if err != nil {
		return data, err
	}
	rows, err = s.pool.Query(ctx, sqlTracePUCs, htx, nonNil(lot.PUCCodes))
	if err != nil {
		return data, err
	}
	if data.PUCs, err = pgx.CollectRows(rows, pgx.RowToStructByPos[TraceCode]); err != nil {
		return data, err
	}
	if lot.PHCCode != "" {
		data.Facility.Code = lot.PHCCode
		err := s.pool.QueryRow(ctx, sqlTraceFacility, htx, lot.PHCCode).Scan(&data.Facility.HasCert)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return data, err
		}
	}
	return data, nil
}
