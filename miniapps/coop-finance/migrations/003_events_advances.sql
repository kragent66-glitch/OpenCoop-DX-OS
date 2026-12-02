-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- coop-finance 0.2.0 (spec 2026-12-02, sections 7 and 14): loan events for the ledger, electricity advances, repayments of more
-- than one kind, and the events this app receives. Money is whole dong (bigint) and every table has htx_code.

-- The member's own account, so a reminder can reach them; the notification audience is core.households.keycloak_user_id.
ALTER TABLE loan_contracts ADD COLUMN member_user_id text NULL CHECK (member_user_id IS NULL OR length(member_user_id) BETWEEN 1 AND 128);

-- A repayment is principal (by hand), an advance paid back (by hand), or the part of a season settlement that paid debt.
-- amount_vnd stays the total; the three columns say what it paid. Every old row was principal.
ALTER TABLE repayments ADD COLUMN kind text NOT NULL DEFAULT 'PRINCIPAL' CHECK (kind IN ('PRINCIPAL', 'ADVANCE', 'SETTLEMENT_OFFSET'));
ALTER TABLE repayments ADD COLUMN principal_vnd bigint NOT NULL DEFAULT 0 CHECK (principal_vnd >= 0);
ALTER TABLE repayments ADD COLUMN interest_vnd bigint NOT NULL DEFAULT 0 CHECK (interest_vnd >= 0);
ALTER TABLE repayments ADD COLUMN advances_vnd bigint NOT NULL DEFAULT 0 CHECK (advances_vnd >= 0);
ALTER TABLE repayments ADD COLUMN source_ref text NULL CHECK (source_ref IS NULL OR length(source_ref) BETWEEN 1 AND 200);
UPDATE repayments SET principal_vnd = amount_vnd;
ALTER TABLE repayments ADD CONSTRAINT repayments_split CHECK (
  amount_vnd = principal_vnd + interest_vnd + advances_vnd
  AND (kind <> 'PRINCIPAL' OR principal_vnd = amount_vnd)
  AND (kind <> 'ADVANCE' OR advances_vnd = amount_vnd));
-- One settlement is offset once, whatever happens to the event that carries it.
CREATE UNIQUE INDEX repayments_source ON repayments (htx_code, source_ref) WHERE source_ref IS NOT NULL;

-- Electricity the cooperative advanced for a household (dragon-fruit lighting.advanced). No interest. Paid back by a repayment of
-- kind ADVANCE or by a settlement offset. One row per lighting log.
CREATE TABLE advances (
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code             text        NOT NULL,
  household_id         text        NOT NULL,
  lighting_id          text        NOT NULL CHECK (length(lighting_id) BETWEEN 1 AND 64),
  amount_vnd           bigint      NOT NULL CHECK (amount_vnd > 0),
  advanced_on          date        NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (htx_code, lighting_id)
);
CREATE INDEX advances_household ON advances (htx_code, household_id);

-- Events received through the core, so one is handled once whatever the outbox delivers (at least once). Written in the same
-- transaction as its effect.
CREATE TABLE received_events (
  htx_code             text        NOT NULL,
  event_id             bigint      NOT NULL,
  topic                text        NOT NULL,
  received_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, event_id)
);

-- The events this app sends (loan.disbursed, loan.repaid): written with the business row, sent after the commit.
CREATE TABLE pending_events (
  id         uuid        NOT NULL DEFAULT gen_random_uuid(),
  htx_code   text        NOT NULL,
  topic      text        NOT NULL CHECK (topic ~ '^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)?$'),
  subject    text        NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),
  payload    jsonb       NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz,
  event_id   bigint,
  attempts   integer     NOT NULL DEFAULT 0,
  last_error text        NOT NULL DEFAULT '' CHECK (length(last_error) <= 200),
  PRIMARY KEY (htx_code, id),
  UNIQUE (htx_code, topic, subject)
);
CREATE INDEX pending_events_unsent ON pending_events (htx_code, created_at) WHERE sent_at IS NULL;

-- Reminders already sent, so approving loan.remind again on the same day tells nobody twice.
CREATE TABLE sent_reminders (
  htx_code             text        NOT NULL,
  dedupe_key           text        NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 200),
  sent_at              timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, dedupe_key)
);
