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

func (s *PgStore) ReceiveEvent(ctx context.Context, htx string, eventID int64, topic string, effect EventEffect, record func(Repayment, Offset) error) (bool, error) {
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
		var seen bool
		if err := tx.QueryRow(ctx, sqlOffsetSeen, htx, offsetRef(o.SettlementID)).Scan(&seen); err != nil {
			return false, err
		}
		if !seen { // a settlement is offset once, whatever event id carries it
			contractID, book, err := loadBook(ctx, tx, htx, o.HouseholdID, o.SeasonCode)
			if err != nil {
				return false, err
			}
			r, applied, write := planOffset(contractID, book, *o)
			if write {
				if err := insertRepayment(ctx, tx, htx, &r); err != nil {
					return false, err
				}
			}
			short := o.Offset.Total() - applied.Total()
			newShortfall := false
			if short > 0 {
				tag, err := tx.Exec(ctx, sqlInsertShortfall, htx, r.SourceRef, o.HouseholdID, o.SeasonCode, o.Offset.Total(), applied.Total())
				if err != nil {
					return false, err
				}
				newShortfall = tag.RowsAffected() == 1
			}
			if r.ID != "" || newShortfall {
				if err := record(r, o.Offset); err != nil {
					return false, err
				}
			}
		}
	}
	return true, tx.Commit(ctx)
}

func offsetRef(settlementID string) string { return "settlement:" + settlementID + ":issued" }

// planOffset is the repayment a settlement offset writes, what it applied, and whether there is anything to write. Principal and
// advances are clamped against the balance with every repayment to date (a hand repayment dated after the as_of day counts);
// interest is the figure of the as_of day, the day the ledger computed it. Without a contract only advances can be paid, and the
// repayment belongs to the household.
func planOffset(contractID string, book loanBook, o SettlementOffset) (Repayment, Offset, bool) {
	all := computeBalance(book, farFuture)
	owed := Balance{InterestVND: computeBalance(book, o.IssuedOn).InterestVND, PrincipalVND: all.PrincipalVND, AdvancesVND: all.AdvancesVND}
	applied := clampOffset(owed, o.Offset)
	r := Repayment{ContractID: contractID, HouseholdID: o.HouseholdID, SeasonCode: o.SeasonCode, AmountVND: applied.Total(), PaidOn: o.IssuedOn,
		RecordedByName: "Quyết toán vụ", Kind: kindOffset, PrincipalVND: applied.PrincipalVND, InterestVND: applied.InterestVND,
		AdvancesVND: applied.AdvancesVND, SourceRef: offsetRef(o.SettlementID)}
	return r, applied, applied.Total() > 0
}

func (s *PgStore) ListShortfalls(ctx context.Context, htx string) ([]Shortfall, error) {
	rows, err := s.pool.Query(ctx, sqlListShortfalls, htx)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Shortfall, error) {
		var f Shortfall
		err := row.Scan(&f.ID, &f.SourceRef, &f.HouseholdID, &f.HouseholdName, &f.SeasonCode, &f.AskedVND, &f.AppliedVND, &f.CreatedAt)
		return f, err
	})
}

func (s *PgStore) ResolveShortfall(ctx context.Context, htx, id, by string) (bool, error) {
	tag, err := s.pool.Exec(ctx, sqlResolveShortfall, htx, id, by)
	return tag.RowsAffected() == 1, err
}

func (s *PgStore) ClaimReminder(ctx context.Context, htx, key string) (bool, error) {
	var got string
	err := s.pool.QueryRow(ctx, sqlClaimReminder, htx, key).Scan(&got)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

func (s *PgStore) ReleaseReminder(ctx context.Context, htx, key string) error {
	_, err := s.pool.Exec(ctx, sqlReleaseReminder, htx, key)
	return err
}
