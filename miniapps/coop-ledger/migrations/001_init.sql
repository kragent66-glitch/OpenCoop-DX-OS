-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- coop-ledger 0.1.0 (spec 2026-11-30, PR 6, Q8 and Q9): the ledger of a cooperative split into internal and external
-- transactions, the season settlement of each member, and the yearly distribution of income by use of services.
-- Money is whole dong; shares are basis points. Every foreign key carries htx_code.

-- One posting of the ledger. scope INTERNAL is a transaction with a member, EXTERNAL one with anyone else; amount_vnd is
-- positive for income and negative for cost. service_usage_vnd is the value of the cooperative's services the member
-- used through this posting, the base of the distribution. (source_app, source_ref) makes a posting idempotent: the
-- same sale or delivery sent twice is one posting. Until core.outbox exists, postings are entered by hand
-- (source_app 'manual'). A posting is never changed: a mistake is fixed by a reversing posting.
CREATE TABLE postings (
  id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code           text        NOT NULL,
  posted_on          date        NOT NULL,
  scope              text        NOT NULL CHECK (scope IN ('INTERNAL', 'EXTERNAL')),
  kind               text        NOT NULL CHECK (kind IN ('SALE', 'PURCHASE', 'SERVICE_FEE', 'INTEREST', 'OTHER_INCOME', 'OTHER_COST')),
  household_id       text        NULL,
  household_name     text        NOT NULL DEFAULT '',
  amount_vnd         bigint      NOT NULL CHECK (amount_vnd <> 0),
  service_usage_vnd  bigint      NOT NULL DEFAULT 0 CHECK (service_usage_vnd >= 0),
  source_app         text        NOT NULL DEFAULT 'manual',
  source_ref         text        NOT NULL DEFAULT '',
  note               text        NOT NULL DEFAULT '',
  created_by_name    text        NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  -- A member's usage only exists on an internal posting with that member.
  CHECK (service_usage_vnd = 0 OR (scope = 'INTERNAL' AND household_id IS NOT NULL)),
  CHECK (scope = 'EXTERNAL' OR household_id IS NOT NULL)
);
CREATE UNIQUE INDEX postings_source ON postings (htx_code, source_app, source_ref) WHERE source_ref <> '';
CREATE INDEX postings_day ON postings (htx_code, posted_on);

-- A member's season settlement: net = sales - principal - interest - fee. Issued, it must be paid within seven days.
-- A negative net (a lost season) is a shortfall that stays owed: the app never writes a debt off; the general assembly's
-- rules decide, outside the app.
CREATE TABLE settlements (
  id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code           text        NOT NULL,
  household_id       text        NOT NULL,
  household_name     text        NOT NULL,
  season_code        text        NOT NULL,
  sales_vnd          bigint      NOT NULL CHECK (sales_vnd >= 0),
  principal_vnd      bigint      NOT NULL CHECK (principal_vnd >= 0),
  interest_vnd       bigint      NOT NULL CHECK (interest_vnd >= 0),
  service_fee_vnd    bigint      NOT NULL CHECK (service_fee_vnd >= 0),
  net_vnd            bigint      NOT NULL,
  status             text        NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'ISSUED', 'PAID', 'VOID')),
  issued_on          date        NULL,
  due_on             date        NULL,
  paid_on            date        NULL,
  created_by_name    text        NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (net_vnd = sales_vnd - principal_vnd - interest_vnd - service_fee_vnd),
  CHECK ((status IN ('ISSUED', 'PAID')) = (issued_on IS NOT NULL AND due_on IS NOT NULL)),
  CHECK (due_on IS NULL OR due_on = issued_on + 7),
  UNIQUE (htx_code, household_id, season_code)
);

-- Members of the supervisory board, named by the manager until the core has a supervisor role. user_id is the member's
-- account; a supervisor checks a distribution prepared by someone else.
CREATE TABLE supervisors (
  htx_code        text        NOT NULL,
  user_id         text        NOT NULL,
  household_name  text        NOT NULL,
  named_by_name   text        NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, user_id)
);

-- The yearly distribution (article 86): the internal and external results of the year, the share kept in funds, and
-- what is left for members, divided by each member's use of services. DRAFT -> CHECKED (a supervisor, not the preparer)
-- -> APPROVED (the manager records the general assembly's decision). Nothing changes after APPROVED.
CREATE TABLE distributions (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code            text        NOT NULL,
  fiscal_year         integer     NOT NULL CHECK (fiscal_year BETWEEN 2000 AND 2100),
  internal_result_vnd bigint      NOT NULL,
  external_result_vnd bigint      NOT NULL,
  fund_bp             integer     NOT NULL CHECK (fund_bp >= 0 AND fund_bp <= 10000),
  distributable_vnd   bigint      NOT NULL CHECK (distributable_vnd >= 0),
  total_usage_vnd     bigint      NOT NULL CHECK (total_usage_vnd >= 0),
  status              text        NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'CHECKED', 'APPROVED')),
  prepared_by_sub     text        NOT NULL,
  prepared_by_name    text        NOT NULL,
  checked_by_sub      text        NOT NULL DEFAULT '',
  checked_by_name     text        NOT NULL DEFAULT '',
  checked_at          timestamptz NULL,
  assembly_ref        text        NOT NULL DEFAULT '',
  approved_on         date        NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (htx_code, id),
  UNIQUE (htx_code, fiscal_year),
  CHECK (checked_by_sub = '' OR checked_by_sub <> prepared_by_sub)
);

CREATE TABLE distribution_lines (
  htx_code        text   NOT NULL,
  distribution_id uuid   NOT NULL,
  household_id    text   NOT NULL,
  household_name  text   NOT NULL,
  usage_vnd       bigint NOT NULL CHECK (usage_vnd >= 0),
  amount_vnd      bigint NOT NULL CHECK (amount_vnd >= 0),
  PRIMARY KEY (htx_code, distribution_id, household_id),
  FOREIGN KEY (htx_code, distribution_id) REFERENCES distributions (htx_code, id) ON DELETE CASCADE
);
