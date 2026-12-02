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

// Posting is one line of the ledger: positive amount is income, negative is cost.
type Posting struct {
	ID              string
	PostedOn        time.Time
	Scope           string // INTERNAL (with a member) or EXTERNAL
	Kind            string
	HouseholdID     string // "" for an external posting without a member
	HouseholdName   string
	SeasonCode      string // "" when the posting belongs to no season
	AmountVND       int64
	ServiceUsageVND int64
	SourceApp       string
	SourceRef       string
	Note            string
	CreatedByName   string
}

// Settlement is a member's season settlement.
type Settlement struct {
	ID            string
	HouseholdID   string
	HouseholdName string
	SeasonCode    string
	SalesVND      int64
	PrincipalVND  int64
	InterestVND   int64
	ServiceFeeVND int64
	NetVND        int64
	Status        string // DRAFT, ISSUED, PAID or VOID
	IssuedOn      *time.Time
	DueOn         *time.Time
	PaidOn        *time.Time
	CreatedByName string
}

// SeasonTotals is what one member's internal postings of one season add up to, by the kind of the posting (README, "Quyết toán
// do AI soạn"): the three amounts of a settlement the ledger knows.
type SeasonTotals struct {
	HouseholdID   string
	HouseholdName string
	SeasonCode    string
	SalesVND      int64
	InterestVND   int64
	ServiceFeeVND int64
}

// Supervisor is a member of the supervisory board, named in the app.
type Supervisor struct {
	UserID        string
	HouseholdName string
	NamedByName   string
}

// Distribution is a yearly distribution of income by use of services.
type Distribution struct {
	ID                string
	FiscalYear        int
	InternalResultVND int64
	ExternalResultVND int64
	FundBP            int
	DistributableVND  int64
	TotalUsageVND     int64
	Status            string // DRAFT, CHECKED or APPROVED
	PreparedBySub     string
	PreparedByName    string
	CheckedBySub      string
	CheckedByName     string
	CheckedAt         *time.Time
	AssemblyRef       string
	ApprovedOn        *time.Time
}

// Line is one member's part of a distribution.
type Line struct {
	DistributionID string
	FiscalYear     int // filled for a member's own lines
	HouseholdID    string
	HouseholdName  string
	UsageVND       int64
	AmountVND      int64
}

// Usage is a member's use of services in a year.
type Usage struct {
	HouseholdID   string
	HouseholdName string
	UsageVND      int64
}

var (
	errDuplicate = errors.New("already there")
)

// Store is the plugin's own database. The cooperative always comes from the verified token.
type Store interface {
	AddPosting(ctx context.Context, htx string, p Posting) error // errDuplicate for a source already posted
	ListPostings(ctx context.Context, htx string, year int, limit int) ([]Posting, error)
	YearResults(ctx context.Context, htx string, year int) (internal, external int64, err error)
	YearUsage(ctx context.Context, htx string, year int) ([]Usage, error)

	// SeasonCandidates are the (member, season) pairs with internal postings and no settlement row, at most limit.
	SeasonCandidates(ctx context.Context, htx string, limit int) ([]SeasonTotals, error)
	SeasonTotals(ctx context.Context, htx, household, season string) (SeasonTotals, bool, error) // false: no internal posting
	FindSettlement(ctx context.Context, htx, household, season string) (Settlement, bool, error) // any status

	CreateSettlement(ctx context.Context, htx string, s Settlement) (string, error) // errDuplicate: one per household and season
	ListSettlements(ctx context.Context, htx string, limit int) ([]Settlement, error)
	// SetSettlement moves a settlement from one state to the next; false when it is not in the state "from".
	// IssueSettlement: DRAFT to ISSUED, due seven days later. record (the audit event) runs inside the transaction before
	// the commit; its error rolls the issue back and is returned.
	IssueSettlement(ctx context.Context, htx, id string, on time.Time, record func() error) (bool, error)
	PaySettlement(ctx context.Context, htx, id string, on time.Time) (bool, error) // ISSUED to PAID
	VoidSettlement(ctx context.Context, htx, id string) (bool, error)              // DRAFT to VOID

	ListSupervisors(ctx context.Context, htx string) ([]Supervisor, error)
	AddSupervisor(ctx context.Context, htx string, s Supervisor) error
	RemoveSupervisor(ctx context.Context, htx, userID string) error

	// CreateDistribution saves the draft with its lines in one transaction; errDuplicate when the year has one.
	CreateDistribution(ctx context.Context, htx string, d Distribution, lines []Line) (string, error)
	ListDistributions(ctx context.Context, htx string) ([]Distribution, error)
	GetDistribution(ctx context.Context, htx, id string) (Distribution, []Line, bool, error)
	CheckDistribution(ctx context.Context, htx, id, sub, name string, at time.Time) (bool, error) // DRAFT to CHECKED, not by the preparer
	// ApproveDistribution: CHECKED to APPROVED, with record (the audit event) inside the transaction as for IssueSettlement.
	ApproveDistribution(ctx context.Context, htx, id, ref string, on time.Time, record func() error) (bool, error)
	DiscardDistribution(ctx context.Context, htx, id string) (bool, error) // a DRAFT only
	// ApprovedLines are the lines of approved distributions for the given households: a member's benefit slips.
	ApprovedLines(ctx context.Context, htx string, households []string) ([]Line, error)
}

// The SQL. Every statement is parameterised and $1 is always the cooperative.
const (
	sqlAddPosting = `INSERT INTO postings (htx_code, posted_on, scope, kind, household_id, household_name, amount_vnd, service_usage_vnd, source_app, source_ref, note, created_by_name, season_code)
VALUES ($1, $2::date, $3, $4, NULLIF($5, ''), $6, $7, $8, $9, $10, $11, $12, $13)`
	sqlListPostings = `SELECT id::text, posted_on, scope, kind, COALESCE(household_id, ''), household_name, amount_vnd, service_usage_vnd, source_app, source_ref, note, created_by_name
FROM postings WHERE htx_code = $1 AND extract(year FROM posted_on) = $2 ORDER BY posted_on DESC, created_at DESC LIMIT $3`
	sqlYearResults = `SELECT COALESCE(sum(amount_vnd) FILTER (WHERE scope = 'INTERNAL'), 0)::bigint, COALESCE(sum(amount_vnd) FILTER (WHERE scope = 'EXTERNAL'), 0)::bigint
FROM postings WHERE htx_code = $1 AND extract(year FROM posted_on) = $2`
	sqlYearUsage = `SELECT household_id, max(household_name), sum(service_usage_vnd)::bigint FROM postings
WHERE htx_code = $1 AND extract(year FROM posted_on) = $2 AND scope = 'INTERNAL' AND household_id IS NOT NULL
GROUP BY household_id HAVING sum(service_usage_vnd) > 0 ORDER BY household_id`

	settlementColumns = `id::text, household_id, household_name, season_code, sales_vnd, principal_vnd, interest_vnd, service_fee_vnd, net_vnd, status,
issued_on, due_on, paid_on, created_by_name`
	// Kind to column: SALE is sales, INTEREST is interest, SERVICE_FEE is the fee; a reversing posting nets out, a total below 0 counts 0.
	seasonSums = `COALESCE(GREATEST(sum(amount_vnd) FILTER (WHERE kind = 'SALE'), 0), 0)::bigint,
COALESCE(GREATEST(sum(amount_vnd) FILTER (WHERE kind = 'INTEREST'), 0), 0)::bigint,
COALESCE(GREATEST(sum(amount_vnd) FILTER (WHERE kind = 'SERVICE_FEE'), 0), 0)::bigint`
	sqlSeasonCandidates = `SELECT p.household_id, max(p.household_name), p.season_code, ` + seasonSums + ` FROM postings p
WHERE p.htx_code = $1 AND p.scope = 'INTERNAL' AND p.household_id IS NOT NULL AND p.season_code <> ''
AND NOT EXISTS (SELECT 1 FROM settlements s WHERE s.htx_code = p.htx_code AND s.household_id = p.household_id AND s.season_code = p.season_code)
GROUP BY p.household_id, p.season_code ORDER BY p.season_code, p.household_id LIMIT $2`
	sqlSeasonTotals = `SELECT household_id, max(household_name), season_code, ` + seasonSums + ` FROM postings
WHERE htx_code = $1 AND scope = 'INTERNAL' AND household_id = $2 AND season_code = $3 GROUP BY household_id, season_code`
	sqlFindSettlement   = `SELECT ` + settlementColumns + ` FROM settlements WHERE htx_code = $1 AND household_id = $2 AND season_code = $3`
	sqlCreateSettlement = `INSERT INTO settlements (htx_code, household_id, household_name, season_code, sales_vnd, principal_vnd, interest_vnd, service_fee_vnd, net_vnd, created_by_name)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id::text`
	sqlListSettlements = `SELECT ` + settlementColumns + ` FROM settlements WHERE htx_code = $1 ORDER BY created_at DESC LIMIT $2`
	sqlIssueSettlement = `UPDATE settlements SET status = 'ISSUED', issued_on = $3::date, due_on = $3::date + 7 WHERE htx_code = $1 AND id = $2::uuid AND status = 'DRAFT'`
	// A negative net is a debt of the member (spec Q8): it stays ISSUED, never marked paid.
	sqlPaySettlement  = `UPDATE settlements SET status = 'PAID', paid_on = $3::date WHERE htx_code = $1 AND id = $2::uuid AND status = 'ISSUED' AND net_vnd >= 0`
	sqlVoidSettlement = `UPDATE settlements SET status = 'VOID' WHERE htx_code = $1 AND id = $2::uuid AND status = 'DRAFT'`

	sqlListSupervisors  = `SELECT user_id, household_name, named_by_name FROM supervisors WHERE htx_code = $1 ORDER BY household_name`
	sqlAddSupervisor    = `INSERT INTO supervisors (htx_code, user_id, household_name, named_by_name) VALUES ($1, $2, $3, $4) ON CONFLICT (htx_code, user_id) DO NOTHING`
	sqlRemoveSupervisor = `DELETE FROM supervisors WHERE htx_code = $1 AND user_id = $2`

	distributionColumns = `id::text, fiscal_year, internal_result_vnd, external_result_vnd, fund_bp, distributable_vnd, total_usage_vnd, status,
prepared_by_sub, prepared_by_name, checked_by_sub, checked_by_name, checked_at, assembly_ref, approved_on`
	sqlCreateDistribution = `INSERT INTO distributions (htx_code, fiscal_year, internal_result_vnd, external_result_vnd, fund_bp, distributable_vnd, total_usage_vnd, prepared_by_sub, prepared_by_name)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id::text`
	sqlAddLine           = `INSERT INTO distribution_lines (htx_code, distribution_id, household_id, household_name, usage_vnd, amount_vnd) VALUES ($1, $2::uuid, $3, $4, $5, $6)`
	sqlListDistributions = `SELECT ` + distributionColumns + ` FROM distributions WHERE htx_code = $1 ORDER BY fiscal_year DESC`
	sqlGetDistribution   = `SELECT ` + distributionColumns + ` FROM distributions WHERE htx_code = $1 AND id = $2::uuid`
	sqlDistributionLines = `SELECT distribution_id::text, household_id, household_name, usage_vnd, amount_vnd FROM distribution_lines
WHERE htx_code = $1 AND distribution_id = $2::uuid ORDER BY amount_vnd DESC, household_name`
	sqlCheckDistribution = `UPDATE distributions SET status = 'CHECKED', checked_by_sub = $3, checked_by_name = $4, checked_at = $5
WHERE htx_code = $1 AND id = $2::uuid AND status = 'DRAFT' AND prepared_by_sub <> $3`
	sqlApproveDistribution = `UPDATE distributions SET status = 'APPROVED', assembly_ref = $3, approved_on = $4::date WHERE htx_code = $1 AND id = $2::uuid AND status = 'CHECKED'`
	sqlDiscardDistribution = `DELETE FROM distributions WHERE htx_code = $1 AND id = $2::uuid AND status = 'DRAFT'`
	sqlApprovedLines       = `SELECT l.distribution_id::text, d.fiscal_year, l.household_id, l.household_name, l.usage_vnd, l.amount_vnd
FROM distribution_lines l JOIN distributions d ON d.htx_code = l.htx_code AND d.id = l.distribution_id
WHERE l.htx_code = $1 AND d.status = 'APPROVED' AND l.household_id = ANY($2) ORDER BY d.fiscal_year DESC`
)

var allSQL = []string{
	sqlAddPosting, sqlSeasonCandidates, sqlSeasonTotals, sqlFindSettlement, sqlListPostings, sqlYearResults, sqlYearUsage, sqlCreateSettlement, sqlListSettlements, sqlIssueSettlement,
	sqlPaySettlement, sqlVoidSettlement, sqlListSupervisors, sqlAddSupervisor, sqlRemoveSupervisor, sqlCreateDistribution, sqlAddLine,
	sqlListDistributions, sqlGetDistribution, sqlDistributionLines, sqlCheckDistribution, sqlApproveDistribution, sqlDiscardDistribution,
	sqlApprovedLines,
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
		return nil, errors.New("DXOS_APP_DB_URL is not a valid PostgreSQL URL")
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

func (s *PgStore) AddPosting(ctx context.Context, htx string, p Posting) error {
	_, err := s.pool.Exec(ctx, sqlAddPosting, htx, p.PostedOn.Format(dateLayout), p.Scope, p.Kind, p.HouseholdID, p.HouseholdName, p.AmountVND,
		p.ServiceUsageVND, p.SourceApp, p.SourceRef, p.Note, p.CreatedByName, p.SeasonCode)
	if isUniqueViolation(err) {
		return errDuplicate
	}
	return err
}

func (s *PgStore) ListPostings(ctx context.Context, htx string, year, limit int) ([]Posting, error) {
	rows, err := s.pool.Query(ctx, sqlListPostings, htx, year, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Posting, error) {
		var p Posting
		err := row.Scan(&p.ID, &p.PostedOn, &p.Scope, &p.Kind, &p.HouseholdID, &p.HouseholdName, &p.AmountVND, &p.ServiceUsageVND,
			&p.SourceApp, &p.SourceRef, &p.Note, &p.CreatedByName)
		return p, err
	})
}

func (s *PgStore) YearResults(ctx context.Context, htx string, year int) (int64, int64, error) {
	var internal, external int64
	err := s.pool.QueryRow(ctx, sqlYearResults, htx, year).Scan(&internal, &external)
	return internal, external, err
}

func (s *PgStore) YearUsage(ctx context.Context, htx string, year int) ([]Usage, error) {
	rows, err := s.pool.Query(ctx, sqlYearUsage, htx, year)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Usage, error) {
		var u Usage
		err := row.Scan(&u.HouseholdID, &u.HouseholdName, &u.UsageVND)
		return u, err
	})
}

func (s *PgStore) SeasonCandidates(ctx context.Context, htx string, limit int) ([]SeasonTotals, error) {
	rows, err := s.pool.Query(ctx, sqlSeasonCandidates, htx, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (SeasonTotals, error) {
		var t SeasonTotals
		err := row.Scan(&t.HouseholdID, &t.HouseholdName, &t.SeasonCode, &t.SalesVND, &t.InterestVND, &t.ServiceFeeVND)
		return t, err
	})
}

func (s *PgStore) SeasonTotals(ctx context.Context, htx, household, season string) (SeasonTotals, bool, error) {
	var t SeasonTotals
	err := s.pool.QueryRow(ctx, sqlSeasonTotals, htx, household, season).Scan(&t.HouseholdID, &t.HouseholdName, &t.SeasonCode, &t.SalesVND, &t.InterestVND, &t.ServiceFeeVND)
	if errors.Is(err, pgx.ErrNoRows) {
		return SeasonTotals{}, false, nil
	}
	return t, err == nil, err
}

func (s *PgStore) FindSettlement(ctx context.Context, htx, household, season string) (Settlement, bool, error) {
	rows, err := s.pool.Query(ctx, sqlFindSettlement, htx, household, season)
	if err != nil {
		return Settlement{}, false, err
	}
	list, err := pgx.CollectRows(rows, scanSettlement)
	if err != nil || len(list) == 0 {
		return Settlement{}, false, err
	}
	return list[0], true, nil
}

func (s *PgStore) CreateSettlement(ctx context.Context, htx string, st Settlement) (string, error) {
	var id string
	err := s.pool.QueryRow(ctx, sqlCreateSettlement, htx, st.HouseholdID, st.HouseholdName, st.SeasonCode, st.SalesVND, st.PrincipalVND,
		st.InterestVND, st.ServiceFeeVND, st.NetVND, st.CreatedByName).Scan(&id)
	if isUniqueViolation(err) {
		return "", errDuplicate
	}
	return id, err
}

func (s *PgStore) ListSettlements(ctx context.Context, htx string, limit int) ([]Settlement, error) {
	rows, err := s.pool.Query(ctx, sqlListSettlements, htx, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, scanSettlement)
}

func scanSettlement(row pgx.CollectableRow) (Settlement, error) {
	var st Settlement
	err := row.Scan(&st.ID, &st.HouseholdID, &st.HouseholdName, &st.SeasonCode, &st.SalesVND, &st.PrincipalVND, &st.InterestVND,
		&st.ServiceFeeVND, &st.NetVND, &st.Status, &st.IssuedOn, &st.DueOn, &st.PaidOn, &st.CreatedByName)
	return st, err
}

func (s *PgStore) exec(ctx context.Context, sql string, args ...any) (bool, error) {
	tag, err := s.pool.Exec(ctx, sql, args...)
	return tag.RowsAffected() == 1, err
}

// execRecorded runs one state change and the audit event of it in one transaction: the change is kept only when record
// succeeded (the pattern of ConfirmDelivery in coop-finance).
func (s *PgStore) execRecorded(ctx context.Context, record func() error, sql string, args ...any) (bool, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	tag, err := tx.Exec(ctx, sql, args...)
	if err != nil || tag.RowsAffected() != 1 {
		return false, err
	}
	if err := record(); err != nil {
		return false, err
	}
	return true, tx.Commit(ctx)
}

func (s *PgStore) IssueSettlement(ctx context.Context, htx, id string, on time.Time, record func() error) (bool, error) {
	return s.execRecorded(ctx, record, sqlIssueSettlement, htx, id, on.Format(dateLayout))
}

func (s *PgStore) PaySettlement(ctx context.Context, htx, id string, on time.Time) (bool, error) {
	return s.exec(ctx, sqlPaySettlement, htx, id, on.Format(dateLayout))
}

func (s *PgStore) VoidSettlement(ctx context.Context, htx, id string) (bool, error) {
	return s.exec(ctx, sqlVoidSettlement, htx, id)
}

func (s *PgStore) ListSupervisors(ctx context.Context, htx string) ([]Supervisor, error) {
	rows, err := s.pool.Query(ctx, sqlListSupervisors, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Supervisor, error) {
		var sv Supervisor
		err := row.Scan(&sv.UserID, &sv.HouseholdName, &sv.NamedByName)
		return sv, err
	})
}

func (s *PgStore) AddSupervisor(ctx context.Context, htx string, sv Supervisor) error {
	_, err := s.pool.Exec(ctx, sqlAddSupervisor, htx, sv.UserID, sv.HouseholdName, sv.NamedByName)
	return err
}

func (s *PgStore) RemoveSupervisor(ctx context.Context, htx, userID string) error {
	_, err := s.pool.Exec(ctx, sqlRemoveSupervisor, htx, userID)
	return err
}

func (s *PgStore) CreateDistribution(ctx context.Context, htx string, d Distribution, lines []Line) (string, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var id string
	err = tx.QueryRow(ctx, sqlCreateDistribution, htx, d.FiscalYear, d.InternalResultVND, d.ExternalResultVND, d.FundBP, d.DistributableVND,
		d.TotalUsageVND, d.PreparedBySub, d.PreparedByName).Scan(&id)
	if isUniqueViolation(err) {
		return "", errDuplicate
	}
	if err != nil {
		return "", err
	}
	for _, l := range lines {
		if _, err := tx.Exec(ctx, sqlAddLine, htx, id, l.HouseholdID, l.HouseholdName, l.UsageVND, l.AmountVND); err != nil {
			return "", err
		}
	}
	return id, tx.Commit(ctx)
}

func scanDistribution(row pgx.Row) (Distribution, error) {
	var d Distribution
	err := row.Scan(&d.ID, &d.FiscalYear, &d.InternalResultVND, &d.ExternalResultVND, &d.FundBP, &d.DistributableVND, &d.TotalUsageVND,
		&d.Status, &d.PreparedBySub, &d.PreparedByName, &d.CheckedBySub, &d.CheckedByName, &d.CheckedAt, &d.AssemblyRef, &d.ApprovedOn)
	return d, err
}

func (s *PgStore) ListDistributions(ctx context.Context, htx string) ([]Distribution, error) {
	rows, err := s.pool.Query(ctx, sqlListDistributions, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Distribution, error) { return scanDistribution(row) })
}

func (s *PgStore) GetDistribution(ctx context.Context, htx, id string) (Distribution, []Line, bool, error) {
	d, err := scanDistribution(s.pool.QueryRow(ctx, sqlGetDistribution, htx, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Distribution{}, nil, false, nil
	}
	if err != nil {
		return Distribution{}, nil, false, err
	}
	rows, err := s.pool.Query(ctx, sqlDistributionLines, htx, id)
	if err != nil {
		return Distribution{}, nil, false, err
	}
	lines, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Line, error) {
		var l Line
		err := row.Scan(&l.DistributionID, &l.HouseholdID, &l.HouseholdName, &l.UsageVND, &l.AmountVND)
		return l, err
	})
	return d, lines, err == nil, err
}

func (s *PgStore) CheckDistribution(ctx context.Context, htx, id, sub, name string, at time.Time) (bool, error) {
	return s.exec(ctx, sqlCheckDistribution, htx, id, sub, name, at)
}

func (s *PgStore) ApproveDistribution(ctx context.Context, htx, id, ref string, on time.Time, record func() error) (bool, error) {
	return s.execRecorded(ctx, record, sqlApproveDistribution, htx, id, ref, on.Format(dateLayout))
}

func (s *PgStore) DiscardDistribution(ctx context.Context, htx, id string) (bool, error) {
	return s.exec(ctx, sqlDiscardDistribution, htx, id)
}

func (s *PgStore) ApprovedLines(ctx context.Context, htx string, households []string) ([]Line, error) {
	rows, err := s.pool.Query(ctx, sqlApprovedLines, htx, households)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Line, error) {
		var l Line
		err := row.Scan(&l.DistributionID, &l.FiscalYear, &l.HouseholdID, &l.HouseholdName, &l.UsageVND, &l.AmountVND)
		return l, err
	})
}
