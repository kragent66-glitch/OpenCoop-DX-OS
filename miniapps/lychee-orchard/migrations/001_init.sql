-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Tables of the lychee-orchard plugin. Every table has htx_code (the CLI checks it) and every query filters by it.
-- The migration runs with search_path set to the app's schema, so the names are not qualified.

CREATE TABLE orchard_blocks (
  htx_code          text        NOT NULL,
  code              text        NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$'),
  name              text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  household_id      text        NULL,  -- core.households.id, checked through Hasura when saved; no FK (core table)
  household_user_id text        NULL,  -- the household's account, copied when saved, for notifications
  area_m2           integer     NOT NULL DEFAULT 0 CHECK (area_m2 >= 0),
  tree_count        integer     NOT NULL DEFAULT 0 CHECK (tree_count >= 0),
  variety           text        NOT NULL DEFAULT 'Vải thiều Thanh Hà' CHECK (char_length(variety) BETWEEN 1 AND 60),
  puc_code          text        NOT NULL DEFAULT '' CHECK (char_length(puc_code) <= 40),
  globalgap_cert_no text        NOT NULL DEFAULT '' CHECK (char_length(globalgap_cert_no) <= 60),
  active            boolean     NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, code)
);

CREATE TABLE spray_products (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code          text        NOT NULL,
  name              text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  active_ingredient text        NOT NULL CHECK (char_length(active_ingredient) BETWEEN 1 AND 120),
  phi_days          integer     NOT NULL CHECK (phi_days BETWEEN 0 AND 90),
  approved          boolean     NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (htx_code, name),
  UNIQUE (htx_code, id)
);

CREATE TABLE spray_logs (
  id               uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code         text          NOT NULL,
  block_code       text          NOT NULL,
  sprayed_on       date          NOT NULL,
  product_id       uuid          NOT NULL,
  dose_amount      numeric(10,2) NOT NULL CHECK (dose_amount > 0),
  dose_unit        text          NOT NULL CHECK (dose_unit IN ('ML_PER_16L', 'G_PER_16L')),
  tanks            integer       NOT NULL CHECK (tanks BETWEEN 1 AND 500),
  phi_days         integer       NOT NULL CHECK (phi_days BETWEEN 0 AND 90),  -- copied from the product
  phi_until        date          GENERATED ALWAYS AS (sprayed_on + phi_days) STORED,
  recorded_by_sub  text          NOT NULL,
  recorded_by_name text          NOT NULL,
  voided_at        timestamptz   NULL,
  voided_by_sub    text          NULL,
  void_reason      text          NULL CHECK (void_reason IS NULL OR char_length(void_reason) BETWEEN 1 AND 200),
  created_at       timestamptz   NOT NULL DEFAULT now(),
  CHECK ((voided_at IS NULL) = (voided_by_sub IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL)),
  FOREIGN KEY (htx_code, block_code) REFERENCES orchard_blocks (htx_code, code),
  FOREIGN KEY (htx_code, product_id) REFERENCES spray_products (htx_code, id)
);
CREATE INDEX spray_logs_block ON spray_logs (htx_code, block_code, phi_until) WHERE voided_at IS NULL;

CREATE TABLE export_batches (
  htx_code             text         NOT NULL,
  batch_code           text         NOT NULL,
  market               text         NOT NULL CHECK (market IN ('CN', 'JP', 'US', 'AU', 'EU', 'KR', 'OTHER')),
  packhouse_code       text         NOT NULL DEFAULT '' CHECK (char_length(packhouse_code) <= 40),
  status               text         NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  irradiation_facility text         NULL CHECK (irradiation_facility IS NULL OR char_length(irradiation_facility) BETWEEN 1 AND 120),
  irradiated_on        date         NULL,
  irradiation_dose_kgy numeric(6,3) NULL CHECK (irradiation_dose_kgy > 0),
  irradiation_cert_no  text         NULL CHECK (irradiation_cert_no IS NULL OR char_length(irradiation_cert_no) BETWEEN 1 AND 60),
  created_by_sub       text         NOT NULL,
  created_by_name      text         NOT NULL,
  created_at           timestamptz  NOT NULL DEFAULT now(),
  closed_at            timestamptz  NULL,
  closed_by_sub        text         NULL,
  PRIMARY KEY (htx_code, batch_code),
  -- the irradiation record is all four fields or none
  CHECK ((irradiation_facility IS NULL) = (irradiated_on IS NULL)
     AND (irradiated_on IS NULL) = (irradiation_dose_kgy IS NULL)
     AND (irradiation_dose_kgy IS NULL) = (irradiation_cert_no IS NULL)),
  CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL) AND (closed_at IS NULL) = (closed_by_sub IS NULL)),
  CHECK (status = 'OPEN' OR market NOT IN ('US', 'AU') OR irradiated_on IS NOT NULL)
);

CREATE TABLE harvest_lots (
  htx_code          text        NOT NULL,
  lot_code          text        NOT NULL,
  block_code        text        NOT NULL,
  harvested_on      date        NOT NULL,
  quantity_kg       integer     NOT NULL CHECK (quantity_kg BETWEEN 1 AND 100000),
  puc_code          text        NOT NULL,  -- copied from the block
  globalgap_cert_no text        NOT NULL,  -- copied from the block
  phi_clear_from    date        NULL,      -- display only: the latest phi_until the gate saw; NULL when the block was never sprayed
  phi_breach        boolean     NOT NULL DEFAULT false,
  export_batch_code text        NULL,
  source            text        NOT NULL CHECK (source IN ('form', 'message')),
  recorded_by_sub   text        NOT NULL,
  recorded_by_name  text        NOT NULL,
  approved_by_sub   text        NULL,      -- the approver of a message draft
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, lot_code),
  -- no CHECK for the PHI gate: a CHECK cannot read spray_logs; the rule runs in Go under the block row lock (section 4.4)
  CHECK ((source = 'message') = (approved_by_sub IS NOT NULL)),
  FOREIGN KEY (htx_code, block_code) REFERENCES orchard_blocks (htx_code, code),
  FOREIGN KEY (htx_code, export_batch_code) REFERENCES export_batches (htx_code, batch_code)
);
CREATE INDEX harvest_lots_block ON harvest_lots (htx_code, block_code, harvested_on);
CREATE INDEX harvest_lots_batch ON harvest_lots (htx_code, export_batch_code);
CREATE INDEX harvest_lots_day ON harvest_lots (htx_code, harvested_on);
