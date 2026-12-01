-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Part 2 of the dragon-fruit plugin: the pesticide catalogue with its pre-harvest interval per market, the cultivation
-- log (append-only: a wrong line is replaced by a correcting line, never changed), fruit grades, daily prices and the
-- intake tickets that the multi-market PHI gate guards (spec, section 3.1).

CREATE TABLE pesticide_items (
  id                uuid        NOT NULL DEFAULT gen_random_uuid(),
  htx_code          text        NOT NULL,
  name              text        NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  active_ingredient text        NOT NULL DEFAULT '' CHECK (length(active_ingredient) <= 120),
  unit              text        NOT NULL DEFAULT '' CHECK (length(unit) <= 20),
  banned_markets    text[]      NOT NULL DEFAULT '{}',
  active            boolean     NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, id),
  UNIQUE (htx_code, name)
);

-- No row for a (pesticide, market) pair means the interval is unknown: the gate then refuses (fail closed).
CREATE TABLE pesticide_market_phis (
  htx_code     text    NOT NULL,
  pesticide_id uuid    NOT NULL,
  market_code  text    NOT NULL,
  phi_days     integer NOT NULL CHECK (phi_days BETWEEN 0 AND 365),
  PRIMARY KEY (htx_code, pesticide_id, market_code),
  FOREIGN KEY (htx_code, pesticide_id) REFERENCES pesticide_items (htx_code, id),
  FOREIGN KEY (htx_code, market_code) REFERENCES export_markets (htx_code, code)
);

CREATE TABLE cultivation_logs (
  id               uuid        NOT NULL DEFAULT gen_random_uuid(),
  htx_code         text        NOT NULL,
  orchard_id       uuid        NOT NULL,
  cycle_id         uuid,
  activity         text        NOT NULL CHECK (activity IN ('SPRAY', 'FERTILIZE', 'BAG_FRUIT', 'PRUNE', 'WATER')),
  pesticide_id     uuid,
  performed_on     date        NOT NULL,
  dose_text        text        NOT NULL DEFAULT '' CHECK (length(dose_text) <= 120),
  recorded_by_sub  text        NOT NULL,
  recorded_by_name text        NOT NULL DEFAULT '',
  created_at       timestamptz NOT NULL DEFAULT now(),
  corrects_id      uuid,
  PRIMARY KEY (htx_code, id),
  FOREIGN KEY (htx_code, orchard_id) REFERENCES orchards (htx_code, id),
  FOREIGN KEY (htx_code, cycle_id) REFERENCES flowering_cycles (htx_code, id),
  FOREIGN KEY (htx_code, pesticide_id) REFERENCES pesticide_items (htx_code, id),
  FOREIGN KEY (htx_code, corrects_id) REFERENCES cultivation_logs (htx_code, id),
  CHECK ((activity = 'SPRAY') = (pesticide_id IS NOT NULL))
);
CREATE INDEX cultivation_logs_orchard ON cultivation_logs (htx_code, orchard_id, performed_on);
-- A line is corrected once: a second correction of the same line is refused, also when two arrive together.
CREATE UNIQUE INDEX cultivation_logs_one_correction ON cultivation_logs (htx_code, corrects_id) WHERE corrects_id IS NOT NULL;

-- The log is evidence for the PHI gate and for export audits, so no line is ever changed or deleted.
CREATE FUNCTION cultivation_logs_refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'cultivation_logs is append-only: add a correcting line instead' USING ERRCODE = 'check_violation';
END;
$$;
CREATE TRIGGER cultivation_logs_append_only BEFORE UPDATE OR DELETE ON cultivation_logs
  FOR EACH ROW EXECUTE FUNCTION cultivation_logs_refuse_change();

CREATE TABLE fruit_grades (
  htx_code     text    NOT NULL,
  code         text    NOT NULL CHECK (code ~ '^[A-Z0-9_]{1,10}$'),
  name_vi      text    NOT NULL CHECK (length(name_vi) BETWEEN 1 AND 40),
  min_weight_g integer NOT NULL DEFAULT 0 CHECK (min_weight_g >= 0),
  max_weight_g integer NOT NULL DEFAULT 0 CHECK (max_weight_g >= 0),
  sort_order   integer NOT NULL DEFAULT 0,
  PRIMARY KEY (htx_code, code)
);

CREATE TABLE daily_prices (
  htx_code    text        NOT NULL,
  price_date  date        NOT NULL,
  market_code text        NOT NULL,
  grade_code  text        NOT NULL,
  price_vnd   bigint      NOT NULL CHECK (price_vnd >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, price_date, market_code, grade_code),
  FOREIGN KEY (htx_code, market_code) REFERENCES export_markets (htx_code, code),
  FOREIGN KEY (htx_code, grade_code) REFERENCES fruit_grades (htx_code, code)
);

-- The unit price is copied from daily_prices when the fruit is weighed, so a later change of the price list never
-- changes a ticket. phi_verified_at is the moment the PHI gate passed, inside the same transaction as the insert.
CREATE TABLE intake_tickets (
  id              uuid             NOT NULL DEFAULT gen_random_uuid(),
  htx_code        text             NOT NULL,
  orchard_id      uuid             NOT NULL,
  cycle_id        uuid,
  household_id    text             NOT NULL DEFAULT '',
  market_code     text             NOT NULL,
  harvested_on    date             NOT NULL,
  grade_code      text             NOT NULL,
  weight_kg       double precision NOT NULL CHECK (weight_kg > 0),
  unit_price_vnd  bigint           NOT NULL CHECK (unit_price_vnd >= 0),
  amount_vnd      bigint           NOT NULL CHECK (amount_vnd >= 0),
  phi_verified_at timestamptz      NOT NULL,
  voided          boolean          NOT NULL DEFAULT false,
  void_reason     text             NOT NULL DEFAULT '' CHECK (length(void_reason) <= 200),
  recorded_by_sub text             NOT NULL,
  created_at      timestamptz      NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, id),
  FOREIGN KEY (htx_code, orchard_id) REFERENCES orchards (htx_code, id),
  FOREIGN KEY (htx_code, cycle_id) REFERENCES flowering_cycles (htx_code, id),
  FOREIGN KEY (htx_code, market_code) REFERENCES export_markets (htx_code, code),
  FOREIGN KEY (htx_code, grade_code) REFERENCES fruit_grades (htx_code, code)
);
CREATE INDEX intake_tickets_day ON intake_tickets (htx_code, harvested_on);
