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
	ReversesID      string // the posting a reversing posting cancels; "" for every other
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
	AdvancesVND   int64      // the part of PrincipalVND that is electricity the cooperative advanced
	ChangedAfter  bool       // a document changed after the settlement was issued: the accountant looks at it
	BasisAsOf     *time.Time // the day the loan balance of the AI's basis was read; nil for a settlement written by hand
}

// SeasonPair is a member and a season that ended, with postings and no settlement yet.
type SeasonPair struct {
	HouseholdID   string
	HouseholdName string
	SeasonCode    string
}

// Season is a season of the calendar the accountant keeps.
type Season struct {
	Code     string
	Name     string
	StartsOn time.Time
	EndsOn   time.Time
}

// Unassigned is a document of another plugin that has no member yet, so it is not a posting.
type Unassigned struct {
	ID         string
	SourceApp  string
	SourceRef  string
	Topic      string
	Kind       string
	AmountVND  int64
	PostedOn   time.Time
	SeasonCode string
}

// Void says a reversing posting is wanted: the posting of (SourceApp, OriginalRef) cancelled under the source_ref Ref.
type Void struct{ SourceApp, OriginalRef, Ref string }

// Effect is what an event does to the ledger: at most one field is set; none (a void without its original, an amount of
// zero) writes nothing, and the event is still recorded.
type Effect struct {
	Posting *Posting    // a document with a member
	Park    *Unassigned // a document without one
	Void    *Void       // a voided document
}

// OutEvent is an event waiting to be sent, or sent.
type OutEvent struct {
	ID       string
	Topic    string
	Subject  string
	Payload  map[string]any
	Attempts int
}

// IssueExtras are what an issued settlement writes with it: its offset postings and its event.
type IssueExtras struct {
	Offsets []Posting
	Event   OutEvent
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
	errOverlap   = errors.New("the season shares days with another")
	errInUse     = errors.New("postings or settlements use the season")
	// errBasisChanged: the postings of the member's season are not the ones the approver saw.
	errBasisChanged = errors.New("the postings of the season changed since the basis was computed")
)

// Store is the plugin's own database. The cooperative always comes from the verified token.
type Store interface {
	AddPosting(ctx context.Context, htx string, p Posting) error // errDuplicate for a source already posted
	ListPostings(ctx context.Context, htx string, year int, limit int) ([]Posting, error)
	YearResults(ctx context.Context, htx string, year int) (internal, external int64, err error)
	YearUsage(ctx context.Context, htx string, year int) ([]Usage, error)
	// PurchaseTotal is what the cooperative bought from its members in [from, to): the internal SALE postings (a member's sale to
	// the cooperative) with their reversing postings, which carry the opposite sign. nil when there is no such posting.
	PurchaseTotal(ctx context.Context, htx string, from, to time.Time) (*int64, error)

	// SeasonCandidates are the (member, season) pairs of seasons that ended before the day, with internal postings and
	// no settlement row, at most limit.
	SeasonCandidates(ctx context.Context, htx string, before time.Time, limit int) ([]SeasonPair, error)
	// SeasonPostings are all the internal postings of a member in a season, those with no season whose day falls in it included:
	// the basis of a settlement. A settlement sums SALE and SERVICE_FEE; the rest only pins the debt in the digest.
	SeasonPostings(ctx context.Context, htx, household, season string) ([]Posting, error)
	FindSettlement(ctx context.Context, htx, household, season string) (Settlement, bool, error) // any status
	FindSettlementByID(ctx context.Context, htx, id string) (Settlement, bool, error)
	// CreateIssuedSettlement writes the settlement as ISSUED (due seven days after on) in one transaction with what
	// build returns: the offset postings and the settlement.issued event. created is false, and nothing is written, when
	// the member already has a settlement for the season (in any status). An error of record rolls everything back.
	// It first takes the member's lock and refuses with errBasisChanged when the season's postings are not exactly basisIDs;
	// record (the audit event) runs last, before the commit.
	CreateIssuedSettlement(ctx context.Context, htx string, st Settlement, on time.Time, basisIDs []string, build func(id string) IssueExtras, record func(id string) error) (Settlement, bool, error)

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

	// Documents of other plugins (receive.go).
	EventReceived(ctx context.Context, htx string, eventID int64) (bool, error)
	// ApplyEvent writes the effect of an event and the fact that it was received in one transaction; false when the event was
	// already received, and then nothing changes.
	ApplyEvent(ctx context.Context, htx string, eventID int64, topic string, effect Effect) (bool, error)
	SeasonOn(ctx context.Context, htx string, day time.Time) (string, error) // "" when no season holds the day
	ListSeasons(ctx context.Context, htx string) ([]Season, error)
	AddSeason(ctx context.Context, htx string, s Season) error // errDuplicate for a code in use, errOverlap for shared days
	DeleteSeason(ctx context.Context, htx, code string) error  // errInUse when a posting or a settlement names the season
	ListUnassigned(ctx context.Context, htx string) ([]Unassigned, error)
	// AssignDocument posts a waiting document to the member; false when it was already assigned or voided.
	AssignDocument(ctx context.Context, htx, id, household, name, by string) (bool, error)

	// The events this plugin sends.
	UnsentEvents(ctx context.Context, htx string, limit int) ([]OutEvent, error)
	MarkEventSent(ctx context.Context, htx, id string, eventID int64) error
	MarkEventFailed(ctx context.Context, htx, id, reason string) error
}

// debtKinds are internal debt: neither income nor cost, so the results, the distribution and the use of services leave them out.
const debtKinds = `('ADVANCE', 'LOAN_DISBURSEMENT', 'LOAN_REPAYMENT', 'SETTLEMENT_OFFSET')`

// The SQL. Every statement is parameterised and $1 is always the cooperative.
const (
	sqlAddPosting = `INSERT INTO postings (htx_code, posted_on, scope, kind, household_id, household_name, amount_vnd, service_usage_vnd, source_app, source_ref, note, created_by_name, season_code)
VALUES ($1, $2::date, $3, $4, NULLIF($5, ''), $6, $7, $8, $9, $10, $11, $12, $13)`
	sqlListPostings = `SELECT id::text, posted_on, scope, kind, COALESCE(household_id, ''), household_name, amount_vnd, service_usage_vnd, source_app, source_ref, note, created_by_name, season_code, COALESCE(reverses_posting_id::text, '')
FROM postings WHERE htx_code = $1 AND extract(year FROM posted_on) = $2 ORDER BY posted_on DESC, created_at DESC LIMIT $3`
	sqlYearResults = `SELECT COALESCE(sum(amount_vnd) FILTER (WHERE scope = 'INTERNAL'), 0)::bigint, COALESCE(sum(amount_vnd) FILTER (WHERE scope = 'EXTERNAL'), 0)::bigint
FROM postings WHERE htx_code = $1 AND extract(year FROM posted_on) = $2 AND kind NOT IN ` + debtKinds + `
`
	sqlPurchaseTotal = `SELECT sum(amount_vnd)::bigint FROM postings
WHERE htx_code = $1 AND scope = 'INTERNAL' AND kind = 'SALE' AND posted_on >= $2::date AND posted_on < $3::date`
	sqlYearUsage = `SELECT household_id, max(household_name), sum(service_usage_vnd)::bigint FROM postings
WHERE htx_code = $1 AND extract(year FROM posted_on) = $2 AND scope = 'INTERNAL' AND household_id IS NOT NULL AND kind NOT IN ` + debtKinds + `
GROUP BY household_id HAVING sum(service_usage_vnd) > 0 ORDER BY household_id`

	settlementColumns = `id::text, household_id, household_name, season_code, sales_vnd, principal_vnd, interest_vnd, service_fee_vnd, net_vnd, status,
issued_on, due_on, paid_on, created_by_name, advances_vnd, changed_after_issue, basis_as_of`
	sqlSeasonCandidates = `SELECT p.household_id, max(p.household_name), se.code FROM seasons se
JOIN postings p ON p.htx_code = se.htx_code AND p.scope = 'INTERNAL' AND p.household_id IS NOT NULL
 AND (p.season_code = se.code OR (p.season_code = '' AND p.source_app <> 'manual' AND p.posted_on BETWEEN se.starts_on AND se.ends_on))
WHERE se.htx_code = $1 AND se.ends_on < $2::date
AND NOT EXISTS (SELECT 1 FROM settlements s WHERE s.htx_code = se.htx_code AND s.household_id = p.household_id AND s.season_code = se.code)
GROUP BY p.household_id, se.code ORDER BY md5(concat(p.household_id, se.code, ($2::date)::text)) LIMIT $3`
	sqlSeasonPostings = `SELECT p.id::text, p.posted_on, p.kind, p.household_name, p.amount_vnd, p.source_ref, p.season_code FROM postings p
WHERE p.htx_code = $1 AND p.scope = 'INTERNAL' AND p.household_id = $2 AND (p.season_code = $3 OR (p.season_code = ''
 AND p.source_app <> 'manual' AND EXISTS (SELECT 1 FROM seasons se WHERE se.htx_code = p.htx_code AND se.code = $3 AND p.posted_on BETWEEN se.starts_on AND se.ends_on))) ORDER BY p.id`
	sqlFindSettlement     = `SELECT ` + settlementColumns + ` FROM settlements WHERE htx_code = $1 AND household_id = $2 AND season_code = $3`
	sqlFindSettlementByID = `SELECT ` + settlementColumns + ` FROM settlements WHERE htx_code = $1 AND id = $2::uuid`
	sqlCreateSettlement   = `INSERT INTO settlements (htx_code, household_id, household_name, season_code, sales_vnd, principal_vnd, interest_vnd, service_fee_vnd, net_vnd, created_by_name)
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
	sqlAddPosting, sqlSeasonCandidates, sqlSeasonPostings, sqlFindSettlement, sqlFindSettlementByID, sqlListPostings, sqlYearResults, sqlYearUsage, sqlPurchaseTotal, sqlCreateSettlement, sqlListSettlements, sqlIssueSettlement,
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
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if p.HouseholdID != "" { // the member's lock, as for an event posting and the issue of a settlement
		if _, err := tx.Exec(ctx, sqlMemberLock, htx, p.HouseholdID); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, sqlAddPosting, htx, p.PostedOn.Format(dateLayout), p.Scope, p.Kind, p.HouseholdID, p.HouseholdName, p.AmountVND,
		p.ServiceUsageVND, p.SourceApp, p.SourceRef, p.Note, p.CreatedByName, p.SeasonCode); err != nil {
		if isUniqueViolation(err) {
			return errDuplicate
		}
		return err
	}
	if p.HouseholdID != "" && p.SeasonCode != "" { // a document after the settlement was issued: the accountant is told
		if _, err := tx.Exec(ctx, sqlMarkChanged, htx, p.HouseholdID, p.SeasonCode); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func (s *PgStore) ListPostings(ctx context.Context, htx string, year, limit int) ([]Posting, error) {
	rows, err := s.pool.Query(ctx, sqlListPostings, htx, year, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Posting, error) {
		var p Posting
		err := row.Scan(&p.ID, &p.PostedOn, &p.Scope, &p.Kind, &p.HouseholdID, &p.HouseholdName, &p.AmountVND, &p.ServiceUsageVND,
			&p.SourceApp, &p.SourceRef, &p.Note, &p.CreatedByName, &p.SeasonCode, &p.ReversesID)
		return p, err
	})
}

func (s *PgStore) YearResults(ctx context.Context, htx string, year int) (int64, int64, error) {
	var internal, external int64
	err := s.pool.QueryRow(ctx, sqlYearResults, htx, year).Scan(&internal, &external)
	return internal, external, err
}

func (s *PgStore) PurchaseTotal(ctx context.Context, htx string, from, to time.Time) (*int64, error) {
	var vnd *int64
	err := s.pool.QueryRow(ctx, sqlPurchaseTotal, htx, from.Format(dateLayout), to.Format(dateLayout)).Scan(&vnd)
	return vnd, err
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

func (s *PgStore) SeasonCandidates(ctx context.Context, htx string, before time.Time, limit int) ([]SeasonPair, error) {
	rows, err := s.pool.Query(ctx, sqlSeasonCandidates, htx, before.Format(dateLayout), limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (SeasonPair, error) {
		var p SeasonPair
		err := row.Scan(&p.HouseholdID, &p.HouseholdName, &p.SeasonCode)
		return p, err
	})
}

type querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

func seasonPostings(ctx context.Context, q querier, htx, household, season string) ([]Posting, error) {
	rows, err := q.Query(ctx, sqlSeasonPostings, htx, household, season)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Posting, error) {
		p := Posting{Scope: "INTERNAL", HouseholdID: household}
		err := row.Scan(&p.ID, &p.PostedOn, &p.Kind, &p.HouseholdName, &p.AmountVND, &p.SourceRef, &p.SeasonCode)
		return p, err
	})
}

func (s *PgStore) SeasonPostings(ctx context.Context, htx, household, season string) ([]Posting, error) {
	return seasonPostings(ctx, s.pool, htx, household, season)
}

func (s *PgStore) FindSettlement(ctx context.Context, htx, household, season string) (Settlement, bool, error) {
	return s.findSettlement(ctx, sqlFindSettlement, htx, household, season)
}

func (s *PgStore) FindSettlementByID(ctx context.Context, htx, id string) (Settlement, bool, error) {
	return s.findSettlement(ctx, sqlFindSettlementByID, htx, id)
}

func (s *PgStore) findSettlement(ctx context.Context, sql string, args ...any) (Settlement, bool, error) {
	rows, err := s.pool.Query(ctx, sql, args...)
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
		&st.ServiceFeeVND, &st.NetVND, &st.Status, &st.IssuedOn, &st.DueOn, &st.PaidOn, &st.CreatedByName, &st.AdvancesVND, &st.ChangedAfter, &st.BasisAsOf)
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
