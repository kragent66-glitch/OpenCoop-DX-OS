// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// The store of part 2: events received, the seasons calendar, documents waiting for a member, the settlement issued
// with one approval, and the events this plugin sends (the same shape as dragon-fruit's).

const (
	maxEventAttempts      = 12 // then the event stays unsent, for a person to look at
	topicSettlementIssued = "settlement.issued"

	sqlEventReceived = `SELECT EXISTS (SELECT 1 FROM received_events WHERE htx_code = $1 AND event_id = $2)`
	sqlRecordEvent   = `INSERT INTO received_events (htx_code, event_id, topic) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`
	// A posting of an event: always internal, no usage; the member's name is the one the ledger already knows. A source
	// posted before, or a posting reversed before, is left alone (ON CONFLICT without a target covers both unique indexes).
	sqlInsertEventPosting = `INSERT INTO postings (htx_code, posted_on, scope, kind, household_id, household_name, amount_vnd, service_usage_vnd, source_app, source_ref, note, created_by_name, season_code, reverses_posting_id)
VALUES ($1, $2::date, 'INTERNAL', $3, $4, COALESCE(NULLIF($5, ''), (SELECT max(household_name) FROM postings WHERE htx_code = $1 AND household_id = $4), ''), $6, 0, $7, $8, $9, $10, $11, NULLIF($12, '')::uuid)
ON CONFLICT DO NOTHING`
	sqlOriginalPosting = `SELECT id::text, posted_on, kind, household_id, household_name, amount_vnd, season_code FROM postings
WHERE htx_code = $1 AND source_app = $2 AND source_ref = $3 AND household_id IS NOT NULL`
	sqlVoidParked   = `UPDATE unassigned_documents SET voided_at = now() WHERE htx_code = $1 AND source_app = $2 AND source_ref = $3 AND assigned_at IS NULL AND voided_at IS NULL`
	sqlParkDocument = `INSERT INTO unassigned_documents (htx_code, source_app, source_ref, topic, kind, amount_vnd, posted_on, season_code)
VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8) ON CONFLICT DO NOTHING`
	sqlMarkChanged = `UPDATE settlements SET changed_after_issue = true WHERE htx_code = $1 AND household_id = $2 AND season_code = $3 AND status IN ('ISSUED', 'PAID')`
	sqlSeasonOn    = `SELECT code FROM seasons WHERE htx_code = $1 AND $2::date BETWEEN starts_on AND ends_on`
	sqlListSeasons = `SELECT code, name, starts_on, ends_on FROM seasons WHERE htx_code = $1 ORDER BY starts_on DESC`
	sqlSeasonLock  = `SELECT pg_advisory_xact_lock(hashtext($1))`
	sqlSeasonClash = `SELECT EXISTS (SELECT 1 FROM seasons WHERE htx_code = $1 AND starts_on <= $3::date AND ends_on >= $2::date)`
	sqlAddSeason   = `INSERT INTO seasons (htx_code, code, name, starts_on, ends_on) VALUES ($1, $2, $3, $4::date, $5::date)`
	sqlSeasonInUse = `SELECT EXISTS (SELECT 1 FROM postings WHERE htx_code = $1 AND season_code = $2) OR EXISTS (SELECT 1 FROM settlements WHERE htx_code = $1 AND season_code = $2)
 OR EXISTS (SELECT 1 FROM postings p JOIN seasons se ON se.htx_code = p.htx_code AND se.code = $2 WHERE p.htx_code = $1 AND p.season_code = '' AND p.source_app <> 'manual' AND p.posted_on BETWEEN se.starts_on AND se.ends_on)`
	// sqlMemberLock serialises everything that writes the postings of one member: a posting and an issued settlement never
	// interleave. Like sqlSeasonLock it reads no table, so it is not in allSQL.
	sqlMemberLock     = `SELECT pg_advisory_xact_lock(hashtext($1::text || '|' || $2::text))`
	sqlDeleteSeason   = `DELETE FROM seasons WHERE htx_code = $1 AND code = $2`
	sqlListUnassigned = `SELECT id::text, source_app, source_ref, topic, kind, amount_vnd, posted_on, season_code FROM unassigned_documents
WHERE htx_code = $1 AND assigned_at IS NULL AND voided_at IS NULL ORDER BY created_at, id`
	sqlAssignDocument = `UPDATE unassigned_documents SET assigned_at = now() WHERE htx_code = $1 AND id = $2::uuid AND assigned_at IS NULL AND voided_at IS NULL
RETURNING source_app, source_ref, topic, kind, amount_vnd, posted_on, season_code`
	sqlInsertIssued = `INSERT INTO settlements (htx_code, household_id, household_name, season_code, sales_vnd, principal_vnd, interest_vnd, service_fee_vnd, net_vnd, created_by_name, advances_vnd, status, issued_on, due_on, basis_as_of)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'ISSUED', $12::date, $12::date + 7, $13::date) ON CONFLICT (htx_code, household_id, season_code) DO NOTHING RETURNING id::text`
	sqlEnqueueEvent = `INSERT INTO pending_events (htx_code, topic, subject, payload) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (htx_code, topic, subject) DO NOTHING`
	sqlUnsentEvents = `SELECT id::text, topic, subject, payload, attempts FROM pending_events
WHERE htx_code = $1 AND sent_at IS NULL AND attempts < $2 ORDER BY created_at, id LIMIT $3`
	sqlMarkEventSent   = `UPDATE pending_events SET sent_at = now(), event_id = $3, last_error = '' WHERE htx_code = $1 AND id = $2::uuid`
	sqlMarkEventFailed = `UPDATE pending_events SET attempts = attempts + 1, last_error = left($3, 200) WHERE htx_code = $1 AND id = $2::uuid`
)

func init() {
	allSQL = append(allSQL, sqlEventReceived, sqlRecordEvent, sqlInsertEventPosting, sqlOriginalPosting, sqlVoidParked, sqlParkDocument, sqlMarkChanged,
		sqlSeasonOn, sqlListSeasons, sqlSeasonClash, sqlSeasonInUse, sqlAddSeason, sqlDeleteSeason, sqlListUnassigned, sqlAssignDocument, sqlInsertIssued,
		sqlEnqueueEvent, sqlUnsentEvents, sqlMarkEventSent, sqlMarkEventFailed)
}

func (s *PgStore) EventReceived(ctx context.Context, htx string, eventID int64) (bool, error) {
	var seen bool
	err := s.pool.QueryRow(ctx, sqlEventReceived, htx, eventID).Scan(&seen)
	return seen, err
}

// insertPosting writes one posting of a document inside tx; a source already posted is left alone. It marks the member's
// settlement of the season "changed after issue" when the posting is new and the settlement was already issued.
func insertPosting(ctx context.Context, tx pgx.Tx, htx string, p Posting) error {
	if p.HouseholdID != "" { // the same lock as the issue of a settlement: no posting slips in between its check and its write
		if _, err := tx.Exec(ctx, sqlMemberLock, htx, p.HouseholdID); err != nil {
			return err
		}
	}
	tag, err := tx.Exec(ctx, sqlInsertEventPosting, htx, p.PostedOn.Format(dateLayout), p.Kind, p.HouseholdID, p.HouseholdName, p.AmountVND,
		p.SourceApp, p.SourceRef, p.Note, p.CreatedByName, p.SeasonCode, p.ReversesID)
	if err != nil || tag.RowsAffected() == 0 || p.SeasonCode == "" || p.SourceApp == "coop-ledger" {
		return err
	}
	_, err = tx.Exec(ctx, sqlMarkChanged, htx, p.HouseholdID, p.SeasonCode)
	return err
}

func (s *PgStore) ApplyEvent(ctx context.Context, htx string, eventID int64, topic string, eff Effect) (bool, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	tag, err := tx.Exec(ctx, sqlRecordEvent, htx, eventID, topic)
	if err != nil || tag.RowsAffected() == 0 {
		return false, err
	}
	switch {
	case eff.Posting != nil:
		err = insertPosting(ctx, tx, htx, *eff.Posting)
	case eff.Park != nil:
		u := eff.Park
		_, err = tx.Exec(ctx, sqlParkDocument, htx, u.SourceApp, u.SourceRef, topic, u.Kind, u.AmountVND, u.PostedOn.Format(dateLayout), u.SeasonCode)
	case eff.Void != nil:
		err = voidDocument(ctx, tx, htx, *eff.Void)
	}
	if err != nil {
		return false, err
	}
	return true, tx.Commit(ctx)
}

// voidDocument reverses the posting the void names, once: the same amount with the opposite sign, the same member, day
// and season. A document still waiting for a member is cancelled. A document the ledger never saw leaves nothing.
func voidDocument(ctx context.Context, tx pgx.Tx, htx string, v Void) error {
	o, found, err := originalPosting(ctx, tx, htx, v)
	if err != nil {
		return err
	}
	if !found {
		// The UPDATE waits for an assignment that holds the parked row; when it finds the row taken (0 rows), the posting
		// of that assignment is committed and is looked up again, so the void never misses it.
		tag, err := tx.Exec(ctx, sqlVoidParked, htx, v.SourceApp, v.OriginalRef)
		if err != nil || tag.RowsAffected() > 0 {
			return err
		}
		if o, found, err = originalPosting(ctx, tx, htx, v); err != nil || !found {
			return err
		}
	}
	return insertPosting(ctx, tx, htx, reversalOf(o, v))
}

func originalPosting(ctx context.Context, tx pgx.Tx, htx string, v Void) (Posting, bool, error) {
	var o Posting
	err := tx.QueryRow(ctx, sqlOriginalPosting, htx, v.SourceApp, v.OriginalRef).Scan(&o.ID, &o.PostedOn, &o.Kind, &o.HouseholdID, &o.HouseholdName, &o.AmountVND, &o.SeasonCode)
	if errors.Is(err, pgx.ErrNoRows) {
		return Posting{}, false, nil
	}
	return o, err == nil, err
}

func (s *PgStore) SeasonOn(ctx context.Context, htx string, day time.Time) (string, error) {
	var code string
	err := s.pool.QueryRow(ctx, sqlSeasonOn, htx, day.Format(dateLayout)).Scan(&code)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return code, err
}

func (s *PgStore) ListSeasons(ctx context.Context, htx string) ([]Season, error) {
	rows, err := s.pool.Query(ctx, sqlListSeasons, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Season, error) {
		var se Season
		err := row.Scan(&se.Code, &se.Name, &se.StartsOn, &se.EndsOn)
		return se, err
	})
}

func (s *PgStore) AddSeason(ctx context.Context, htx string, se Season) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, sqlSeasonLock, htx); err != nil {
		return err
	}
	var clash bool
	if err := tx.QueryRow(ctx, sqlSeasonClash, htx, se.StartsOn.Format(dateLayout), se.EndsOn.Format(dateLayout)).Scan(&clash); err != nil {
		return err
	}
	if clash {
		return errOverlap
	}
	if _, err := tx.Exec(ctx, sqlAddSeason, htx, se.Code, se.Name, se.StartsOn.Format(dateLayout), se.EndsOn.Format(dateLayout)); err != nil {
		if isUniqueViolation(err) {
			return errDuplicate
		}
		return err
	}
	return tx.Commit(ctx)
}

func (s *PgStore) DeleteSeason(ctx context.Context, htx, code string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, sqlSeasonLock, htx); err != nil { // the lock of AddSeason
		return err
	}
	var used bool
	if err := tx.QueryRow(ctx, sqlSeasonInUse, htx, code).Scan(&used); err != nil {
		return err
	}
	if used {
		return errInUse
	}
	if _, err := tx.Exec(ctx, sqlDeleteSeason, htx, code); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *PgStore) ListUnassigned(ctx context.Context, htx string) ([]Unassigned, error) {
	rows, err := s.pool.Query(ctx, sqlListUnassigned, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Unassigned, error) {
		var u Unassigned
		err := row.Scan(&u.ID, &u.SourceApp, &u.SourceRef, &u.Topic, &u.Kind, &u.AmountVND, &u.PostedOn, &u.SeasonCode)
		return u, err
	})
}

func (s *PgStore) AssignDocument(ctx context.Context, htx, id, household, name, by string) (bool, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var u Unassigned
	err = tx.QueryRow(ctx, sqlAssignDocument, htx, id).Scan(&u.SourceApp, &u.SourceRef, &u.Topic, &u.Kind, &u.AmountVND, &u.PostedOn, &u.SeasonCode)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if u.SeasonCode == "" { // a season added since the document arrived
		if err := tx.QueryRow(ctx, sqlSeasonOn, htx, u.PostedOn.Format(dateLayout)).Scan(&u.SeasonCode); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return false, err
		}
	}
	if err := insertPosting(ctx, tx, htx, assignedPosting(u, household, name, by)); err != nil {
		return false, err
	}
	return true, tx.Commit(ctx)
}

func (s *PgStore) CreateIssuedSettlement(ctx context.Context, htx string, st Settlement, on time.Time, basisIDs []string, build func(id string) IssueExtras, record func(id string) error) (Settlement, bool, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Settlement{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, sqlMemberLock, htx, st.HouseholdID); err != nil {
		return Settlement{}, false, err
	}
	current, err := seasonPostings(ctx, tx, htx, st.HouseholdID, st.SeasonCode)
	if err != nil {
		return Settlement{}, false, err
	}
	if !sameIDs(current, basisIDs) {
		return Settlement{}, false, errBasisChanged
	}
	var id string
	err = tx.QueryRow(ctx, sqlInsertIssued, htx, st.HouseholdID, st.HouseholdName, st.SeasonCode, st.SalesVND, st.PrincipalVND, st.InterestVND,
		st.ServiceFeeVND, st.NetVND, st.CreatedByName, st.AdvancesVND, on.Format(dateLayout), st.BasisAsOf.Format(dateLayout)).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return Settlement{}, false, nil // the member has a settlement for the season already
	}
	if err != nil {
		return Settlement{}, false, err
	}
	extras := build(id)
	for _, p := range extras.Offsets {
		if err := insertPosting(ctx, tx, htx, p); err != nil {
			return Settlement{}, false, err
		}
	}
	raw, err := json.Marshal(extras.Event.Payload)
	if err != nil {
		return Settlement{}, false, err
	}
	if _, err := tx.Exec(ctx, sqlEnqueueEvent, htx, extras.Event.Topic, extras.Event.Subject, string(raw)); err != nil {
		return Settlement{}, false, err
	}
	if err := record(id); err != nil { // the audit event goes last, so nothing waits on the core while rows are locked longer than needed
		return Settlement{}, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Settlement{}, false, err
	}
	st.ID, st.Status, st.IssuedOn = id, "ISSUED", &on
	due := on.AddDate(0, 0, 7)
	st.DueOn = &due
	return st, true, nil
}

// sameIDs says whether the postings are exactly the ids (the approver's basis).
func sameIDs(postings []Posting, ids []string) bool {
	if len(postings) != len(ids) {
		return false
	}
	want := map[string]bool{}
	for _, id := range ids {
		want[id] = true
	}
	for _, p := range postings {
		if !want[p.ID] {
			return false
		}
	}
	return true
}

func (s *PgStore) UnsentEvents(ctx context.Context, htx string, limit int) ([]OutEvent, error) {
	rows, err := s.pool.Query(ctx, sqlUnsentEvents, htx, maxEventAttempts, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (OutEvent, error) {
		var e OutEvent
		err := row.Scan(&e.ID, &e.Topic, &e.Subject, &e.Payload, &e.Attempts)
		return e, err
	})
}

func (s *PgStore) MarkEventSent(ctx context.Context, htx, id string, eventID int64) error {
	_, err := s.pool.Exec(ctx, sqlMarkEventSent, htx, id, eventID)
	return err
}

func (s *PgStore) MarkEventFailed(ctx context.Context, htx, id, reason string) error {
	_, err := s.pool.Exec(ctx, sqlMarkEventFailed, htx, id, reason)
	return err
}

// reversalOf is the posting that cancels o, under the source_ref the void event carries.
func reversalOf(o Posting, v Void) Posting {
	return Posting{PostedOn: o.PostedOn, Scope: "INTERNAL", Kind: o.Kind, HouseholdID: o.HouseholdID, HouseholdName: o.HouseholdName, SeasonCode: o.SeasonCode,
		AmountVND: -o.AmountVND, SourceApp: v.SourceApp, SourceRef: v.Ref, ReversesID: o.ID, Note: "Đảo bút toán " + v.OriginalRef,
		CreatedByName: "Tự động: " + v.SourceApp}
}

// assignedPosting is the posting of a document the accountant gave a member.
func assignedPosting(u Unassigned, household, name, by string) Posting {
	return Posting{PostedOn: u.PostedOn, Scope: "INTERNAL", Kind: u.Kind, HouseholdID: household, HouseholdName: name, SeasonCode: u.SeasonCode,
		AmountVND: u.AmountVND, SourceApp: u.SourceApp, SourceRef: u.SourceRef, Note: "Chứng từ gán thành viên bởi " + by, CreatedByName: "Tự động: " + u.SourceApp}
}
