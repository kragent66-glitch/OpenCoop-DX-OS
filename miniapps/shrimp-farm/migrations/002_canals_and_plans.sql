-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- shrimp-farm 0.2.0 (spec 2026-11-30, PR 1: Q0 steps 3-4 and Q1): canal routes, the new facts of a pond, and the
-- stocking plans that keep ponds of one canal from taking water at the same time. Every table has htx_code.

-- A canal route feeds water to the ponds along it. water_intake_status is set by the manager or the officer for now;
-- the disease reports of a later version will set BLOCKED_DISEASE.
CREATE TABLE canal_routes (
  htx_code            text        NOT NULL,
  code                text        NOT NULL,
  name                text        NOT NULL,
  tide_zone           text        NOT NULL DEFAULT '',
  water_intake_status text        NOT NULL DEFAULT 'OPEN' CHECK (water_intake_status IN ('OPEN', 'ADVISORY', 'BLOCKED_DISEASE')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, code)
);

-- The new columns either allow NULL or have a default, so the ponds of 0.1.0 stay valid. An existing pond is taken
-- as intensive (THAM_CANH), the farming its daily feeding log was built for; the manager changes it on the pond page.
-- household_id is core.households.id (a cuid). The app checks it against the households the caller can read through
-- Hasura before saving; there is no foreign key, because the table belongs to the core.
-- disease_lock and withdrawal_until are only stored here: the gates that use them come with the disease reports and
-- the drug log (PR 3).
ALTER TABLE ponds
  ADD COLUMN household_id       text    NULL,
  ADD COLUMN canal_route_code   text    NULL,
  ADD COLUMN farming_mode       text    NOT NULL DEFAULT 'THAM_CANH' CHECK (farming_mode IN ('THAM_CANH', 'QCCT')),
  ADD COLUMN aquaculture_reg_no text    NOT NULL DEFAULT '',
  ADD COLUMN vietgap_certified  boolean NOT NULL DEFAULT false,
  ADD COLUMN disease_lock       boolean NOT NULL DEFAULT false,
  ADD COLUMN withdrawal_until   date    NULL,
  ADD FOREIGN KEY (htx_code, canal_route_code) REFERENCES canal_routes (htx_code, code);

-- One stocking of one pond: a season of an intensive pond, or one extra stocking of an improved-extensive (QCCT) one.
-- The water intake window is what must not overlap another PLANNED plan on the same canal route; the app checks it
-- while it holds a lock on the canal's row, so two plans saved at the same moment cannot both pass.
CREATE TABLE crop_plans (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code         text        NOT NULL,
  pond_code        text        NOT NULL,
  season_code      text        NOT NULL,
  intake_from      date        NOT NULL,
  intake_to        date        NOT NULL,
  stock_on         date        NOT NULL,
  seed_quantity    integer     NOT NULL CHECK (seed_quantity > 0),
  note             text        NOT NULL DEFAULT '',
  status           text        NOT NULL DEFAULT 'PLANNED' CHECK (status IN ('PLANNED', 'CANCELLED')),
  created_by_sub   text        NOT NULL,
  created_by_name  text        NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (intake_to >= intake_from),
  CHECK (stock_on >= intake_from),
  FOREIGN KEY (htx_code, pond_code) REFERENCES ponds (htx_code, code)
);
CREATE INDEX crop_plans_season ON crop_plans (htx_code, season_code);
CREATE INDEX crop_plans_pond ON crop_plans (htx_code, pond_code, status);
