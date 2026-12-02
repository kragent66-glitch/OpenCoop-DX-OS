// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// The loan book of one household and season, the advances, and the events this app receives.

// farFuture is "every row counts": the day used when the whole book is wanted, not a balance on a given day.
var farFuture = time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC)

// loadBook reads what computeBalance needs. contractID is "" when the household has no contract in the season; the household's
// advances are loaded all the same.
func loadBook(ctx context.Context, q querier, htx, household, season string) (string, loanBook, error) {
	var book loanBook
	var contractID string
	err := q.QueryRow(ctx, sqlBookContract, htx, household, season).Scan(&contractID, &book.InterestBP)
	if errors.Is(err, pgx.ErrNoRows) {
		contractID = ""
	} else if err != nil {
		return "", loanBook{}, err
	}
	collect := func(sql string, args []any, scan func(pgx.Rows) error) error {
		rows, err := q.Query(ctx, sql, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			if err := scan(rows); err != nil {
				return err
			}
		}
		return rows.Err()
	}
	if contractID != "" {
		err = collect(sqlBookDeliveries, []any{htx, contractID}, func(r pgx.Rows) error {
			var d bookDelivery
			err := r.Scan(&d.ConfirmedAt, &d.AmountVND)
			book.Deliveries = append(book.Deliveries, d)
			return err
		})
		if err == nil {
			err = collect(sqlBookRepayments, []any{htx, contractID}, func(r pgx.Rows) error {
				var p bookRepayment
				err := r.Scan(&p.PaidOn, &p.PrincipalVND, &p.InterestVND)
				book.Repayments = append(book.Repayments, p)
				return err
			})
		}
		if err != nil {
			return "", loanBook{}, err
		}
	}
	for _, source := range []struct {
		sql string
		out *[]datedAmount
	}{{sqlBookAdvances, &book.Advances}, {sqlBookAdvancePaid, &book.AdvanceRepayments}} {
		err = collect(source.sql, []any{htx, household}, func(r pgx.Rows) error {
			var a datedAmount
			err := r.Scan(&a.On, &a.AmountVND)
			*source.out = append(*source.out, a)
			return err
		})
		if err != nil {
			return "", loanBook{}, err
		}
	}
	return contractID, book, nil
}

func (s *PgStore) LoanBook(ctx context.Context, htx, household, season string) (string, loanBook, error) {
	return loadBook(ctx, s.pool, htx, household, season)
}

func (s *PgStore) AdvanceBalances(ctx context.Context, htx string) (map[string]int64, error) {
	rows, err := s.pool.Query(ctx, sqlAdvanceBalances, htx)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int64{}
	for rows.Next() {
		var household string
		var owed int64
		if err := rows.Scan(&household, &owed); err != nil {
			return nil, err
		}
		out[household] = owed
	}
	return out, rows.Err()
}

func (s *PgStore) ListAdvances(ctx context.Context, htx string, limit int) ([]Advance, error) {
	rows, err := s.pool.Query(ctx, sqlListAdvances, htx, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Advance, error) {
		var a Advance
		err := row.Scan(&a.LightingID, &a.HouseholdID, &a.AmountVND, &a.AdvancedOn)
		return a, err
	})
}

func (s *PgStore) Received(ctx context.Context, htx string, eventID int64) (bool, error) {
	var seen bool
	err := s.pool.QueryRow(ctx, sqlReceived, htx, eventID).Scan(&seen)
	return seen, err
}

func (s *PgStore) ReceiveEvent(ctx context.Context, htx string, eventID int64, topic string, effect EventEffect, record func(Repayment) error) (bool, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	tag, err := tx.Exec(ctx, sqlInsertReceived, htx, eventID, topic)
	if err != nil {
		return false, err
	}
	if tag.RowsAffected() == 0 {
		return false, nil // delivered before: the effect is already in
	}
	if a := effect.Advance; a != nil {
		if _, err := tx.Exec(ctx, sqlInsertAdvance, htx, a.HouseholdID, a.LightingID, a.AmountVND, a.AdvancedOn.Format(dateLayout)); err != nil {
			return false, err
		}
	}
	if o := effect.Offset; o != nil {
		// The same pool lock as a repayment, so an offset and a manual repayment of one contract never both read the old balance.
		if _, _, err := scanPool(tx.QueryRow(ctx, sqlLockPool, htx)); err != nil {
			return false, err
		}
		contractID, book, err := loadBook(ctx, tx, htx, o.HouseholdID, o.SeasonCode)
		if err != nil {
			return false, err
		}
		if r, ok := offsetRepayment(contractID, book, *o); ok {
			if err := insertRepayment(ctx, tx, htx, &r); err != nil {
				return false, err
			}
			if r.ID != "" {
				if err := record(r); err != nil {
					return false, err
				}
			}
		}
	}
	return true, tx.Commit(ctx)
}

// offsetRepayment is the repayment a settlement offset writes on the household's contract of the season, clamped to what is owed on the
// day it was issued; false when there is no contract or nothing is owed.
func offsetRepayment(contractID string, book loanBook, o SettlementOffset) (Repayment, bool) {
	if contractID == "" {
		return Repayment{}, false
	}
	got := clampOffset(computeBalance(book, o.IssuedOn), o.Offset)
	if got.Total() == 0 {
		return Repayment{}, false
	}
	return Repayment{ContractID: contractID, AmountVND: got.Total(), PaidOn: o.IssuedOn, RecordedByName: "Quyết toán vụ", Kind: kindOffset,
		PrincipalVND: got.PrincipalVND, InterestVND: got.InterestVND, AdvancesVND: got.AdvancesVND, SourceRef: "settlement:" + o.SettlementID + ":issued"}, true
}

func (s *PgStore) ReminderSent(ctx context.Context, htx, key string) (bool, error) {
	var sent bool
	err := s.pool.QueryRow(ctx, sqlReminderSent, htx, key).Scan(&sent)
	return sent, err
}

func (s *PgStore) MarkReminderSent(ctx context.Context, htx, key string) error {
	_, err := s.pool.Exec(ctx, sqlMarkReminder, htx, key)
	return err
}
