-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- coop-finance 0.2.0 (review of Task 7): a season settlement can pay back electricity advances of a household that has no
-- contract that season. Such an offset belongs to the household, not to a contract, and it never touches principal or interest.
ALTER TABLE repayments ALTER COLUMN contract_id DROP NOT NULL;
ALTER TABLE repayments ADD COLUMN household_id text NULL CHECK (household_id IS NULL OR length(household_id) BETWEEN 1 AND 128);
ALTER TABLE repayments ADD CONSTRAINT repayments_owner CHECK (
  (contract_id IS NOT NULL AND household_id IS NULL)
  OR (contract_id IS NULL AND household_id IS NOT NULL AND kind = 'SETTLEMENT_OFFSET' AND principal_vnd = 0 AND interest_vnd = 0));
CREATE INDEX repayments_household ON repayments (htx_code, household_id) WHERE household_id IS NOT NULL;

-- What a settlement offset asked for and the book could not take (the debt was already paid): the accountant owes the member
-- the difference and marks it done on the contracts page. One row per settlement.
CREATE TABLE offset_shortfalls (
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code             text        NOT NULL,
  source_ref           text        NOT NULL CHECK (length(source_ref) BETWEEN 1 AND 200),
  household_id         text        NOT NULL,
  season_code          text        NOT NULL,
  asked_vnd            bigint      NOT NULL CHECK (asked_vnd > 0),
  applied_vnd          bigint      NOT NULL CHECK (applied_vnd >= 0 AND applied_vnd < asked_vnd),
  created_at           timestamptz NOT NULL DEFAULT now(),
  resolved_at          timestamptz NULL,
  resolved_by_name     text        NOT NULL DEFAULT '',
  UNIQUE (htx_code, source_ref)
);
