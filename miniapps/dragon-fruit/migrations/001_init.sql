-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Tables of the dragon-fruit plugin, part 1: export markets, growing-area codes (PUC), packing facilities (PHC),
-- orchards, flowering cycles and lighting logs. Every table has htx_code (the CLI checks it) and every foreign key
-- names the pair (htx_code, id), so a row of one cooperative can never point at a row of another.
-- The migration runs with search_path set to the app's schema, so the names are not qualified.

CREATE TABLE export_markets (
  htx_code     text        NOT NULL,
  code         text        NOT NULL CHECK (code ~ '^[A-Z]{2}$'),
  name_vi      text        NOT NULL CHECK (length(name_vi) BETWEEN 1 AND 60),
  requires_puc boolean     NOT NULL DEFAULT false,
  requires_phc boolean     NOT NULL DEFAULT false,
  active       boolean     NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, code)
);

-- A growing-area code (PUC) is valid for the markets it lists, from valid_from to valid_to (both included).
CREATE TABLE growing_area_codes (
  id              uuid        NOT NULL DEFAULT gen_random_uuid(),
  htx_code        text        NOT NULL,
  code            text        NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$'),
  allowed_markets text[]      NOT NULL DEFAULT '{}',
  valid_from      date        NOT NULL,
  valid_to        date        NOT NULL,
  cert_file_key   text        NOT NULL DEFAULT '',
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, id),
  UNIQUE (htx_code, code),
  CHECK (valid_from <= valid_to)
);

-- A packing facility code (PHC).
CREATE TABLE packing_facilities (
  id              uuid        NOT NULL DEFAULT gen_random_uuid(),
  htx_code        text        NOT NULL,
  code            text        NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$'),
  name            text        NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  allowed_markets text[]      NOT NULL DEFAULT '{}',
  valid_to        date        NOT NULL,
  cert_file_key   text        NOT NULL DEFAULT '',
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, id),
  UNIQUE (htx_code, code)
);

-- household_id is the id of a household of the core (read through Hasura with the user's token): the app's role
-- cannot reach the core's tables, so it is kept as text and never a foreign key.
CREATE TABLE orchards (
  id               uuid        NOT NULL DEFAULT gen_random_uuid(),
  htx_code         text        NOT NULL,
  household_id     text        NOT NULL DEFAULT '',
  code             text        NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$'),
  name             text        NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  area_m2          integer     NOT NULL DEFAULT 0 CHECK (area_m2 >= 0),
  pillar_count     integer     NOT NULL CHECK (pillar_count BETWEEN 1 AND 100000),
  variety          text        NOT NULL CHECK (variety IN ('white', 'red', 'yellow')),
  planted_year     integer     NOT NULL CHECK (planted_year BETWEEN 1950 AND 2100),
  puc_id           uuid,
  vietgap_file_key text        NOT NULL DEFAULT '',
  active           boolean     NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, id),
  UNIQUE (htx_code, code),
  FOREIGN KEY (htx_code, puc_id) REFERENCES growing_area_codes (htx_code, id)
);

-- Several cycles of one orchard can be OPEN at the same time: a natural flowering and a lighting one overlap.
CREATE TABLE flowering_cycles (
  id                  uuid        NOT NULL DEFAULT gen_random_uuid(),
  htx_code            text        NOT NULL,
  orchard_id          uuid        NOT NULL,
  cycle_code          text        NOT NULL CHECK (cycle_code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$'),
  kind                text        NOT NULL CHECK (kind IN ('NATURAL', 'LIGHTING')),
  bloom_on            date        NOT NULL,
  expected_harvest_on date        NOT NULL,
  estimated_kg        double precision NOT NULL DEFAULT 0 CHECK (estimated_kg >= 0),
  status              text        NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'HARVESTING', 'CLOSED')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, id),
  UNIQUE (htx_code, orchard_id, cycle_code),
  FOREIGN KEY (htx_code, orchard_id) REFERENCES orchards (htx_code, id),
  CHECK (expected_harvest_on >= bloom_on)
);
CREATE INDEX flowering_cycles_harvest ON flowering_cycles (htx_code, status, expected_harvest_on);

-- Night lighting of a LIGHTING cycle. advanced_by_htx marks the electricity the cooperative paid in advance
-- (settled later through coop-finance, see the README).
CREATE TABLE lighting_logs (
  id                   uuid        NOT NULL DEFAULT gen_random_uuid(),
  htx_code             text        NOT NULL,
  orchard_id           uuid        NOT NULL,
  cycle_id             uuid        NOT NULL,
  started_on           date        NOT NULL,
  nights               integer     NOT NULL CHECK (nights BETWEEN 1 AND 120),
  pillars_lit          integer     NOT NULL CHECK (pillars_lit BETWEEN 1 AND 100000),
  kwh_consumed         double precision NOT NULL CHECK (kwh_consumed >= 0),
  electricity_cost_vnd bigint      NOT NULL CHECK (electricity_cost_vnd >= 0),
  advanced_by_htx      boolean     NOT NULL DEFAULT false,
  recorded_by_sub      text        NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, id),
  FOREIGN KEY (htx_code, orchard_id) REFERENCES orchards (htx_code, id),
  FOREIGN KEY (htx_code, cycle_id) REFERENCES flowering_cycles (htx_code, id)
);
CREATE INDEX lighting_logs_orchard ON lighting_logs (htx_code, orchard_id, started_on);
