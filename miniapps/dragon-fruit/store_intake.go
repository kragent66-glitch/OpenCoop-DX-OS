// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"math"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
)

// Pesticide is one product of the cooperative's catalogue, with its pre-harvest interval per market.
type Pesticide struct {
	ID               string
	Name             string
	ActiveIngredient string
	Unit             string
	BannedMarkets    []string
	Active           bool
	PHIs             map[string]int // market code -> days; a market missing here has no interval declared
}

// CultivationLog is one line of the append-only cultivation log. A wrong line is replaced by a line naming it in CorrectsID.
type CultivationLog struct {
	ID             string
	OrchardID      string
	OrchardCode    string
	CycleID        string
	CycleCode      string
	Activity       string // SPRAY, FERTILIZE, BAG_FRUIT, PRUNE or WATER
	PesticideID    string // set for SPRAY only
	PesticideName  string
	PerformedOn    time.Time
	Dose           string
	RecordedBySub  string
	RecordedByName string
	CreatedAt      time.Time
	CorrectsID     string
	Corrected      bool // another line replaces this one
}

// Grade is a fruit grade (G1, G2, G3, REJECT) with its weight range.
type Grade struct {
	Code       string
	NameVI     string
	MinWeightG int
	MaxWeightG int
	SortOrder  int
}

// Price is the published price of one grade for one market on one day.
type Price struct {
	Date     time.Time
	Market   string
	Grade    string
	PriceVND int64
}

// Ticket is one intake ticket: fruit of one grade from one orchard, weighed for one market.
type Ticket struct {
	ID            string
	OrchardID     string
	OrchardCode   string
	CycleID       string
	CycleCode     string
	HouseholdID   string
	Market        string
	Grade         string
	HarvestedOn   time.Time
	WeightKg      float64
	UnitPriceVND  int64
	AmountVND     int64
	PHIVerifiedAt time.Time
	Voided        bool
	VoidReason    string
	RecordedBySub string
	CreatedAt     time.Time
	InBatch       bool // the ticket went into a packing batch: it is fixed from then on
}

// IntakeFacts is what the gate of a ticket reads inside the transaction: the sprays of the orchard for the market and
// the published price of the grade.
type IntakeFacts struct {
	Sprays   []SprayFact
	PriceVND int64
	HasPrice bool
}

// errNotFound: the row named does not exist for the cooperative (or the orchard is stopped).
var errNotFound = errors.New("not found")

// errAlreadyCorrected: a log line can be corrected once.
var errAlreadyCorrected = errors.New("the line is already corrected")

// IntakeStore keeps the pesticide catalogue, the cultivation log, the grades and prices, and the intake tickets.
type IntakeStore interface {
	ListPesticides(ctx context.Context, htx string) ([]Pesticide, error)
	SavePesticide(ctx context.Context, htx string, pesticide Pesticide) error // creates or changes the product of that name
	SetPHI(ctx context.Context, htx, pesticideID, market string, days int) error

	ListLogs(ctx context.Context, htx, orchardID string, limit int) ([]CultivationLog, error) // orchardID "" means every orchard
	GetLog(ctx context.Context, htx, id string) (CultivationLog, bool, error)
	// AddLog locks the orchard, so a spray and a ticket of the same orchard never pass each other.
	AddLog(ctx context.Context, htx string, line CultivationLog) error

	ListGrades(ctx context.Context, htx string) ([]Grade, error)
	SaveGrade(ctx context.Context, htx string, grade Grade) error
	ListPrices(ctx context.Context, htx string, day time.Time) ([]Price, error)
	SavePrice(ctx context.Context, htx string, price Price) error

	// CreateTicket locks the orchard (it must be active), reads the facts, and saves the ticket only when gate accepts
	// them: the unit price is copied from the price list and the amount computed, all in one transaction. A refusal of
	// gate comes back unchanged and nothing is saved.
	CreateTicket(ctx context.Context, htx string, ticket Ticket, gate func(IntakeFacts) error) (Ticket, error)
	ListTickets(ctx context.Context, htx string, day time.Time, limit int) ([]Ticket, error)
	GetTicket(ctx context.Context, htx, id string) (Ticket, bool, error)
	VoidTicket(ctx context.Context, htx, id, reason string) (bool, error)
	IntakeTotals(ctx context.Context, htx string, day time.Time) (tickets int, weightKg float64, err error)
	// IntakeWeight is the weight of the confirmed tickets harvested in [from, to), nil when there are none.
	IntakeWeight(ctx context.Context, htx string, from, to time.Time) (*float64, error)
}

// amountOf is weight times unit price, rounded to the dong.
func amountOf(weightKg float64, unitPrice int64) int64 {
	return int64(math.Round(weightKg * float64(unitPrice)))
}

const (
	sqlListPesticides = `SELECT p.id::text, p.name, p.active_ingredient, p.unit, p.banned_markets, p.active,
COALESCE(array_agg(m.market_code ORDER BY m.market_code) FILTER (WHERE m.market_code IS NOT NULL), '{}'),
COALESCE(array_agg(m.phi_days ORDER BY m.market_code) FILTER (WHERE m.market_code IS NOT NULL), '{}')
FROM pesticide_items p LEFT JOIN pesticide_market_phis m ON m.htx_code = p.htx_code AND m.pesticide_id = p.id
WHERE p.htx_code = $1 GROUP BY p.htx_code, p.id ORDER BY p.name`
	sqlSavePesticide = `INSERT INTO pesticide_items (htx_code, name, active_ingredient, unit, banned_markets, active) VALUES ($1, $2, $3, $4, $5, $6)
ON CONFLICT (htx_code, name) DO UPDATE SET active_ingredient = EXCLUDED.active_ingredient, unit = EXCLUDED.unit,
banned_markets = EXCLUDED.banned_markets, active = EXCLUDED.active`
	sqlSetPHI = `INSERT INTO pesticide_market_phis (htx_code, pesticide_id, market_code, phi_days) VALUES ($1, $2::uuid, $3, $4)
ON CONFLICT (htx_code, pesticide_id, market_code) DO UPDATE SET phi_days = EXCLUDED.phi_days`

	logColumns = `l.id::text, l.orchard_id::text, o.code, COALESCE(l.cycle_id::text, ''), COALESCE(c.cycle_code, ''), l.activity,
COALESCE(l.pesticide_id::text, ''), COALESCE(p.name, ''), l.performed_on, l.dose_text, l.recorded_by_sub, l.recorded_by_name,
l.created_at, COALESCE(l.corrects_id::text, ''),
EXISTS (SELECT 1 FROM cultivation_logs x WHERE x.htx_code = l.htx_code AND x.corrects_id = l.id)`
	logFrom = ` FROM cultivation_logs l JOIN orchards o ON o.htx_code = l.htx_code AND o.id = l.orchard_id
LEFT JOIN flowering_cycles c ON c.htx_code = l.htx_code AND c.id = l.cycle_id
LEFT JOIN pesticide_items p ON p.htx_code = l.htx_code AND p.id = l.pesticide_id`
	sqlListLogs = `SELECT ` + logColumns + logFrom + ` WHERE l.htx_code = $1 AND ($2::text = '' OR l.orchard_id::text = $2)
ORDER BY l.performed_on DESC, l.created_at DESC LIMIT $3`
	sqlGetLog      = `SELECT ` + logColumns + logFrom + ` WHERE l.htx_code = $1 AND l.id = $2::uuid`
	sqlLockOrchard = `SELECT id FROM orchards WHERE htx_code = $1 AND id = $2::uuid AND active FOR UPDATE`
	sqlAddLog      = `INSERT INTO cultivation_logs (htx_code, orchard_id, cycle_id, activity, pesticide_id, performed_on, dose_text,
recorded_by_sub, recorded_by_name, corrects_id) VALUES ($1, $2::uuid, NULLIF($3, '')::uuid, $4, NULLIF($5, '')::uuid, $6::date, $7, $8, $9,
NULLIF($10, '')::uuid)`

	sqlListGrades = `SELECT code, name_vi, min_weight_g, max_weight_g, sort_order FROM fruit_grades WHERE htx_code = $1 ORDER BY sort_order, code`
	sqlSaveGrade  = `INSERT INTO fruit_grades (htx_code, code, name_vi, min_weight_g, max_weight_g, sort_order) VALUES ($1, $2, $3, $4, $5, $6)
ON CONFLICT (htx_code, code) DO UPDATE SET name_vi = EXCLUDED.name_vi, min_weight_g = EXCLUDED.min_weight_g,
max_weight_g = EXCLUDED.max_weight_g, sort_order = EXCLUDED.sort_order`
	sqlListPrices = `SELECT price_date, market_code, grade_code, price_vnd FROM daily_prices WHERE htx_code = $1 AND price_date = $2::date
ORDER BY market_code, grade_code`
	sqlSavePrice = `INSERT INTO daily_prices (htx_code, price_date, market_code, grade_code, price_vnd) VALUES ($1, $2::date, $3, $4, $5)
ON CONFLICT (htx_code, price_date, market_code, grade_code) DO UPDATE SET price_vnd = EXCLUDED.price_vnd, updated_at = now()`

	// The sprays the gate reads: the lines that no other line corrects (a correcting line stands for the one it
	// replaces), of the orchard, in the window up to the harvest date, with the interval of the ticket's market.
	sqlSprayFacts = `SELECT p.name, l.performed_on, p.banned_markets, m.phi_days
FROM cultivation_logs l
JOIN pesticide_items p ON p.htx_code = l.htx_code AND p.id = l.pesticide_id
LEFT JOIN pesticide_market_phis m ON m.htx_code = l.htx_code AND m.pesticide_id = l.pesticide_id AND m.market_code = $3
WHERE l.htx_code = $1 AND l.orchard_id = $2::uuid AND l.activity = 'SPRAY'
AND l.performed_on <= $4::date AND l.performed_on >= $4::date - 365
AND NOT EXISTS (SELECT 1 FROM cultivation_logs c WHERE c.htx_code = l.htx_code AND c.corrects_id = l.id)
ORDER BY l.performed_on`
	sqlTicketPrice = `SELECT price_vnd FROM daily_prices WHERE htx_code = $1 AND price_date = $2::date AND market_code = $3 AND grade_code = $4`
	sqlAddTicket   = `INSERT INTO intake_tickets (htx_code, orchard_id, cycle_id, household_id, market_code, harvested_on, grade_code, weight_kg,
unit_price_vnd, amount_vnd, phi_verified_at, recorded_by_sub) VALUES ($1, $2::uuid, NULLIF($3, '')::uuid, $4, $5, $6::date, $7, $8, $9, $10, now(), $11)
RETURNING id::text, phi_verified_at, created_at`

	ticketColumns = `t.id::text, t.orchard_id::text, o.code, COALESCE(t.cycle_id::text, ''), COALESCE(c.cycle_code, ''), t.household_id,
t.market_code, t.grade_code, t.harvested_on, t.weight_kg, t.unit_price_vnd, t.amount_vnd, t.phi_verified_at, t.voided, t.void_reason,
t.recorded_by_sub, t.created_at, EXISTS (SELECT 1 FROM batch_tickets b WHERE b.htx_code = t.htx_code AND b.ticket_id = t.id)`
	ticketFrom = ` FROM intake_tickets t JOIN orchards o ON o.htx_code = t.htx_code AND o.id = t.orchard_id
LEFT JOIN flowering_cycles c ON c.htx_code = t.htx_code AND c.id = t.cycle_id`
	sqlListTickets = `SELECT ` + ticketColumns + ticketFrom + ` WHERE t.htx_code = $1 AND t.harvested_on = $2::date
ORDER BY t.created_at DESC LIMIT $3`
	sqlGetTicket    = `SELECT ` + ticketColumns + ticketFrom + ` WHERE t.htx_code = $1 AND t.id = $2::uuid`
	sqlVoidTicket   = `UPDATE intake_tickets SET voided = true, void_reason = $3 WHERE htx_code = $1 AND id = $2::uuid AND NOT voided`
	sqlIntakeTotals = `SELECT count(*), COALESCE(sum(weight_kg), 0) FROM intake_tickets WHERE htx_code = $1 AND harvested_on = $2::date AND NOT voided`
	sqlIntakeWeight = `SELECT sum(weight_kg) FROM intake_tickets WHERE htx_code = $1 AND harvested_on >= $2::date AND harvested_on < $3::date AND NOT voided`
)

var _ = register(sqlListPesticides, sqlSavePesticide, sqlSetPHI, sqlListLogs, sqlGetLog, sqlLockOrchard, sqlAddLog,
	sqlListGrades, sqlSaveGrade, sqlListPrices, sqlSavePrice, sqlSprayFacts, sqlTicketPrice, sqlAddTicket,
	sqlListTickets, sqlGetTicket, sqlVoidTicket, sqlIntakeTotals, sqlIntakeWeight)

func (s *PgStore) ListPesticides(ctx context.Context, htx string) ([]Pesticide, error) {
	rows, err := s.pool.Query(ctx, sqlListPesticides, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Pesticide, error) {
		var p Pesticide
		var markets []string
		var days []int32
		err := row.Scan(&p.ID, &p.Name, &p.ActiveIngredient, &p.Unit, &p.BannedMarkets, &p.Active, &markets, &days)
		p.PHIs = make(map[string]int, len(markets))
		for i := range markets {
			if i < len(days) {
				p.PHIs[markets[i]] = int(days[i])
			}
		}
		return p, err
	})
}

func (s *PgStore) SavePesticide(ctx context.Context, htx string, p Pesticide) error {
	_, err := s.pool.Exec(ctx, sqlSavePesticide, htx, p.Name, p.ActiveIngredient, p.Unit, nonNil(p.BannedMarkets), p.Active)
	return err
}

func (s *PgStore) SetPHI(ctx context.Context, htx, pesticideID, market string, days int) error {
	_, err := s.pool.Exec(ctx, sqlSetPHI, htx, pesticideID, market, days)
	return err
}

func scanLog(row pgx.Row) (CultivationLog, error) {
	var l CultivationLog
	err := row.Scan(&l.ID, &l.OrchardID, &l.OrchardCode, &l.CycleID, &l.CycleCode, &l.Activity, &l.PesticideID, &l.PesticideName,
		&l.PerformedOn, &l.Dose, &l.RecordedBySub, &l.RecordedByName, &l.CreatedAt, &l.CorrectsID, &l.Corrected)
	return l, err
}

func (s *PgStore) ListLogs(ctx context.Context, htx, orchardID string, limit int) ([]CultivationLog, error) {
	rows, err := s.pool.Query(ctx, sqlListLogs, htx, orchardID, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (CultivationLog, error) { return scanLog(row) })
}

func (s *PgStore) GetLog(ctx context.Context, htx, id string) (CultivationLog, bool, error) {
	l, err := scanLog(s.pool.QueryRow(ctx, sqlGetLog, htx, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return CultivationLog{}, false, nil
	}
	return l, err == nil, err
}

// lockOrchard takes the row lock of an active orchard inside tx; errNotFound when it is missing or stopped.
func lockOrchard(ctx context.Context, tx pgx.Tx, htx, orchardID string) error {
	var id string
	err := tx.QueryRow(ctx, sqlLockOrchard, htx, orchardID).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return errNotFound
	}
	return err
}

func (s *PgStore) AddLog(ctx context.Context, htx string, l CultivationLog) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }() // a no-op once committed
	if err := lockOrchard(ctx, tx, htx, l.OrchardID); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, sqlAddLog, htx, l.OrchardID, l.CycleID, l.Activity, l.PesticideID, l.PerformedOn.Format(dateLayout), l.Dose,
		l.RecordedBySub, l.RecordedByName, l.CorrectsID)
	if isUniqueViolation(err) {
		return errAlreadyCorrected
	}
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *PgStore) ListGrades(ctx context.Context, htx string) ([]Grade, error) {
	rows, err := s.pool.Query(ctx, sqlListGrades, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Grade, error) {
		var g Grade
		err := row.Scan(&g.Code, &g.NameVI, &g.MinWeightG, &g.MaxWeightG, &g.SortOrder)
		return g, err
	})
}

func (s *PgStore) SaveGrade(ctx context.Context, htx string, g Grade) error {
	_, err := s.pool.Exec(ctx, sqlSaveGrade, htx, g.Code, g.NameVI, g.MinWeightG, g.MaxWeightG, g.SortOrder)
	return err
}

func (s *PgStore) ListPrices(ctx context.Context, htx string, day time.Time) ([]Price, error) {
	rows, err := s.pool.Query(ctx, sqlListPrices, htx, day.Format(dateLayout))
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Price, error) {
		var p Price
		err := row.Scan(&p.Date, &p.Market, &p.Grade, &p.PriceVND)
		return p, err
	})
}

func (s *PgStore) SavePrice(ctx context.Context, htx string, p Price) error {
	_, err := s.pool.Exec(ctx, sqlSavePrice, htx, p.Date.Format(dateLayout), p.Market, p.Grade, p.PriceVND)
	return err
}

func (s *PgStore) CreateTicket(ctx context.Context, htx string, t Ticket, gate func(IntakeFacts) error) (Ticket, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Ticket{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := lockOrchard(ctx, tx, htx, t.OrchardID); err != nil {
		return Ticket{}, err
	}
	day := t.HarvestedOn.Format(dateLayout)
	rows, err := tx.Query(ctx, sqlSprayFacts, htx, t.OrchardID, t.Market, day)
	if err != nil {
		return Ticket{}, err
	}
	sprays, err := collectSprayFacts(rows)
	if err != nil {
		return Ticket{}, err
	}
	facts := IntakeFacts{Sprays: sprays}
	err = tx.QueryRow(ctx, sqlTicketPrice, htx, day, t.Market, t.Grade).Scan(&facts.PriceVND)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
	case err != nil:
		return Ticket{}, err
	default:
		facts.HasPrice = true
	}
	if err := gate(facts); err != nil {
		return Ticket{}, err
	}
	t.UnitPriceVND = facts.PriceVND
	t.AmountVND = amountOf(t.WeightKg, t.UnitPriceVND)
	err = tx.QueryRow(ctx, sqlAddTicket, htx, t.OrchardID, t.CycleID, t.HouseholdID, t.Market, day, t.Grade, t.WeightKg,
		t.UnitPriceVND, t.AmountVND, t.RecordedBySub).Scan(&t.ID, &t.PHIVerifiedAt, &t.CreatedAt)
	if err != nil {
		return Ticket{}, err
	}
	if err := enqueueEvent(ctx, tx, htx, topicIntakeConfirmed, "ticket:"+t.ID+":confirmed", intakeConfirmedPayload(t)); err != nil {
		return Ticket{}, err // the ticket and its event are saved together, or neither is
	}
	return t, tx.Commit(ctx)
}

func scanTicket(row pgx.Row) (Ticket, error) {
	var t Ticket
	err := row.Scan(&t.ID, &t.OrchardID, &t.OrchardCode, &t.CycleID, &t.CycleCode, &t.HouseholdID, &t.Market, &t.Grade, &t.HarvestedOn,
		&t.WeightKg, &t.UnitPriceVND, &t.AmountVND, &t.PHIVerifiedAt, &t.Voided, &t.VoidReason, &t.RecordedBySub, &t.CreatedAt, &t.InBatch)
	return t, err
}

func (s *PgStore) ListTickets(ctx context.Context, htx string, day time.Time, limit int) ([]Ticket, error) {
	rows, err := s.pool.Query(ctx, sqlListTickets, htx, day.Format(dateLayout), limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Ticket, error) { return scanTicket(row) })
}

func (s *PgStore) GetTicket(ctx context.Context, htx, id string) (Ticket, bool, error) {
	t, err := scanTicket(s.pool.QueryRow(ctx, sqlGetTicket, htx, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Ticket{}, false, nil
	}
	return t, err == nil, err
}

// VoidTicket voids a ticket and writes its intake.voided event in one transaction, so a receiver that took the ticket
// in can take it out.
func (s *PgStore) VoidTicket(ctx context.Context, htx, id, reason string) (bool, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	tag, err := tx.Exec(ctx, sqlVoidTicket, htx, id, reason)
	if isRaised(err) {
		return false, errTicketPacked // the trigger of a ticket in a batch
	}
	if err != nil || tag.RowsAffected() != 1 {
		return false, err
	}
	if err := enqueueEvent(ctx, tx, htx, topicIntakeVoided, "ticket:"+id+":voided", map[string]any{"ticket_id": id}); err != nil {
		return false, err
	}
	return true, tx.Commit(ctx)
}

func (s *PgStore) IntakeTotals(ctx context.Context, htx string, day time.Time) (int, float64, error) {
	var count int
	var kg float64
	err := s.pool.QueryRow(ctx, sqlIntakeTotals, htx, day.Format(dateLayout)).Scan(&count, &kg)
	return count, kg, err
}

func (s *PgStore) IntakeWeight(ctx context.Context, htx string, from, to time.Time) (*float64, error) {
	var kg *float64
	err := s.pool.QueryRow(ctx, sqlIntakeWeight, htx, from.Format(dateLayout), to.Format(dateLayout)).Scan(&kg)
	return kg, err
}

// PHIText is the interval of the product for a market as the catalogue shows it, or "" when none is declared.
func (p Pesticide) PHIText(market string) string {
	days, ok := p.PHIs[market]
	if !ok {
		return ""
	}
	return strconv.Itoa(days)
}

// collectSprayFacts reads the rows of sqlSprayFacts.
func collectSprayFacts(rows pgx.Rows) ([]SprayFact, error) {
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (SprayFact, error) {
		var f SprayFact
		var days *int32
		err := row.Scan(&f.Pesticide, &f.PerformedOn, &f.BannedMarkets, &days)
		if days != nil {
			d := int(*days)
			f.PHIDays = &d
		}
		return f, err
	})
}
