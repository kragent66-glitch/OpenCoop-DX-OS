-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- shrimp-farm 0.5.0 (spec 2026-11-30, PR 4, Q7): harvest schedules, joint lots offered to several buyers, size-banded
-- quotes and weigh tickets at the pond bank confirmed by both sides. Weights are whole grams and prices whole dong,
-- so a settlement adds up to the dong.

-- A harvest announced ahead (the spec asks two to three weeks). It may not fall inside the pond's drug withdrawal.
CREATE TABLE harvest_schedules (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code         text        NOT NULL,
  pond_code        text        NOT NULL,
  planned_on       date        NOT NULL,
  expected_g       bigint      NOT NULL CHECK (expected_g > 0),
  expected_size    integer     NOT NULL CHECK (expected_size > 0 AND expected_size <= 1000),
  status           text        NOT NULL DEFAULT 'PLANNED' CHECK (status IN ('PLANNED', 'OFFERED', 'SOLD', 'CANCELLED')),
  created_by_name  text        NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (htx_code, id),
  FOREIGN KEY (htx_code, pond_code) REFERENCES ponds (htx_code, code)
);
CREATE INDEX harvest_schedules_day ON harvest_schedules (htx_code, planned_on);

-- A joint lot: the schedules of one harvest window offered together to several buyers.
CREATE TABLE lot_rfqs (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code         text        NOT NULL,
  title            text        NOT NULL,
  harvest_on       date        NOT NULL,
  status           text        NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'AWARDED', 'CLOSED')),
  awarded_buyer    text        NOT NULL DEFAULT '',
  created_by_name  text        NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  closed_on        date        NULL,
  UNIQUE (htx_code, id)
);

CREATE TABLE lot_rfq_items (
  htx_code    text NOT NULL,
  rfq_id      uuid NOT NULL,
  schedule_id uuid NOT NULL,
  PRIMARY KEY (htx_code, rfq_id, schedule_id),
  UNIQUE (htx_code, schedule_id), -- a schedule is offered in one lot only
  FOREIGN KEY (htx_code, rfq_id) REFERENCES lot_rfqs (htx_code, id),
  FOREIGN KEY (htx_code, schedule_id) REFERENCES harvest_schedules (htx_code, id)
);

-- One price of one buyer for one size band (shrimp per kg, both ends included). The quotes of a lot are shown to every
-- member, so the price is public inside the cooperative.
CREATE TABLE buyer_quotes (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code        text        NOT NULL,
  rfq_id          uuid        NOT NULL,
  buyer_name      text        NOT NULL,
  buyer_phone     text        NOT NULL DEFAULT '',
  size_from       integer     NOT NULL CHECK (size_from > 0),
  size_to         integer     NOT NULL CHECK (size_to >= size_from AND size_to <= 1000),
  price_vnd_per_kg bigint     NOT NULL CHECK (price_vnd_per_kg > 0),
  created_by_name text        NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (htx_code, rfq_id) REFERENCES lot_rfqs (htx_code, id)
);
CREATE INDEX buyer_quotes_rfq ON buyer_quotes (htx_code, rfq_id);

-- A weigh ticket at the pond bank: gross weight, the ice taken off, the counted size and the awarded price for that size.
-- The member and the buyer each confirm it. The buyer has no account: they confirm through the ticket's own address,
-- which holds buyer_token (shown as a QR code at the bank). A ticket is never changed: a wrong one is voided before both
-- sides confirmed it, and a new one is written.
CREATE TABLE weigh_tickets (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code            text        NOT NULL,
  rfq_id              uuid        NOT NULL,
  pond_code           text        NOT NULL,
  gross_g             bigint      NOT NULL CHECK (gross_g > 0),
  ice_pct_x10         integer     NOT NULL CHECK (ice_pct_x10 >= 0 AND ice_pct_x10 <= 300), -- tenths of a percent, 0 to 30 %
  net_g               bigint      NOT NULL CHECK (net_g > 0 AND net_g <= gross_g),
  size_per_kg         integer     NOT NULL CHECK (size_per_kg > 0 AND size_per_kg <= 1000),
  price_vnd_per_kg    bigint      NOT NULL CHECK (price_vnd_per_kg > 0),
  amount_vnd          bigint      NOT NULL CHECK (amount_vnd > 0),
  buyer_name          text        NOT NULL,
  buyer_token         text        NOT NULL,
  member_confirmed_at timestamptz NULL,
  member_confirmed_by text        NOT NULL DEFAULT '',
  member_on_behalf    boolean     NOT NULL DEFAULT false,
  buyer_confirmed_at  timestamptz NULL,
  status              text        NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'VOID')),
  weighed_by_name     text        NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (buyer_token),
  FOREIGN KEY (htx_code, rfq_id) REFERENCES lot_rfqs (htx_code, id),
  FOREIGN KEY (htx_code, pond_code) REFERENCES ponds (htx_code, code)
);
CREATE INDEX weigh_tickets_rfq ON weigh_tickets (htx_code, rfq_id);

-- The lot of a pond made when a joint lot is closed: one per pond and joint lot, so closing again after a failure
-- does not make a second one.
ALTER TABLE harvests ADD COLUMN rfq_id uuid NULL;
CREATE UNIQUE INDEX harvests_one_per_rfq_pond ON harvests (htx_code, rfq_id, pond_code) WHERE rfq_id IS NOT NULL;
