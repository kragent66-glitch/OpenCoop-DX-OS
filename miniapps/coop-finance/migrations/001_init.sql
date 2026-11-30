-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- coop-finance 0.1.0 (spec 2026-11-30, PR 5, Q3): joint purchase of farm inputs and internal lending, shared by every
-- cooperative whatever it produces. Money is whole dong (bigint); a share is basis points (500 = 5,00 %). Every table
-- has htx_code and every foreign key carries it, so no row can point at another cooperative's row.

-- The lending pool of a cooperative: the equity it lends from, and the two caps of Decree 113/2024, art. 19 as the spec
-- reads it. The CHECKs keep the caps at 5 % or below whoever saves them.
CREATE TABLE pool_configs (
  htx_code             text        PRIMARY KEY,
  equity_pool_vnd      bigint      NOT NULL CHECK (equity_pool_vnd > 0),
  max_member_bp        integer     NOT NULL DEFAULT 500 CHECK (max_member_bp > 0 AND max_member_bp <= 500),
  max_overdue_bp       integer     NOT NULL DEFAULT 500 CHECK (max_overdue_bp > 0 AND max_overdue_bp <= 500),
  updated_by_name      text        NOT NULL,
  updated_at           timestamptz NOT NULL DEFAULT now()
);

-- A loan contract of one household for one season. household_id is core.households.id, checked through Hasura when the
-- contract is made; household_name is a copy for the accountant's lists.
CREATE TABLE loan_contracts (
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code             text        NOT NULL,
  household_id         text        NOT NULL,
  household_name       text        NOT NULL,
  season_code          text        NOT NULL,
  limit_vnd            bigint      NOT NULL CHECK (limit_vnd > 0),
  interest_bp_per_year integer     NOT NULL CHECK (interest_bp_per_year >= 0 AND interest_bp_per_year <= 10000),
  due_on               date        NOT NULL,
  created_by_name      text        NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (htx_code, id),
  UNIQUE (htx_code, household_id, season_code)
);

-- A joint purchase: one input bought together, priced by several suppliers; the manager picks one.
CREATE TABLE purchases (
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code             text        NOT NULL,
  item_name            text        NOT NULL,
  unit                 text        NOT NULL,
  status               text        NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'AWARDED')),
  awarded_quote_id     uuid        NULL,
  created_by_name      text        NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (htx_code, id)
);

CREATE TABLE supplier_quotes (
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code             text        NOT NULL,
  purchase_id          uuid        NOT NULL,
  supplier_name        text        NOT NULL,
  unit_price_vnd       bigint      NOT NULL CHECK (unit_price_vnd > 0),
  note                 text        NOT NULL DEFAULT '',
  created_by_name      text        NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (htx_code, id),
  FOREIGN KEY (htx_code, purchase_id) REFERENCES purchases (htx_code, id)
);
ALTER TABLE purchases ADD FOREIGN KEY (htx_code, awarded_quote_id) REFERENCES supplier_quotes (htx_code, id);

-- A delivery of the input to a household on credit. It is a disbursement only once the member confirmed receiving it
-- (confirmed_at); until then it counts against the caps as committed, never as debt.
CREATE TABLE deliveries (
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code             text        NOT NULL,
  purchase_id          uuid        NOT NULL,
  contract_id          uuid        NOT NULL,
  quantity             bigint      NOT NULL CHECK (quantity > 0),
  unit_price_vnd       bigint      NOT NULL CHECK (unit_price_vnd > 0),
  amount_vnd           bigint      NOT NULL CHECK (amount_vnd > 0),
  status               text        NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'CONFIRMED', 'VOID')),
  confirmed_at         timestamptz NULL,
  confirmed_by_name    text        NOT NULL DEFAULT '',
  created_by_name      text        NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'CONFIRMED') = (confirmed_at IS NOT NULL)),
  FOREIGN KEY (htx_code, purchase_id) REFERENCES purchases (htx_code, id),
  FOREIGN KEY (htx_code, contract_id) REFERENCES loan_contracts (htx_code, id)
);
CREATE INDEX deliveries_contract ON deliveries (htx_code, contract_id, status);

-- A repayment of a contract's principal. Interest and the season settlement belong to coop-ledger (PR 6).
CREATE TABLE repayments (
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code             text        NOT NULL,
  contract_id          uuid        NOT NULL,
  amount_vnd           bigint      NOT NULL CHECK (amount_vnd > 0),
  paid_on              date        NOT NULL,
  recorded_by_name     text        NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (htx_code, contract_id) REFERENCES loan_contracts (htx_code, id)
);
CREATE INDEX repayments_contract ON repayments (htx_code, contract_id);
