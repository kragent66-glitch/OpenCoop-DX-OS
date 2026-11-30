-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Tables of the shrimp-farm plugin. Every table has htx_code (the CLI checks it) and every query filters by it.
-- The migration runs with search_path set to the app's schema, so the names are not qualified.

CREATE TABLE ponds (
  htx_code   text        NOT NULL,
  code       text        NOT NULL,
  name       text        NOT NULL,
  area_m2    integer     NOT NULL DEFAULT 0 CHECK (area_m2 >= 0),
  active     boolean     NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, code)
);

-- The feeding log. A line is edited only on the day it was written (Vietnam time); afterwards a new line with
-- corrects_id set replaces it. recorded_by_* stay inside the app: the public trace page never reads them.
CREATE TABLE feedings (
  id               uuid             PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code         text             NOT NULL,
  pond_code        text             NOT NULL,
  fed_on           date             NOT NULL,
  feed_type        text             NOT NULL,
  amount_kg        double precision NOT NULL CHECK (amount_kg > 0),
  recorded_by_sub  text             NOT NULL,
  recorded_by_name text             NOT NULL,
  created_at       timestamptz      NOT NULL,
  corrects_id      uuid             REFERENCES feedings (id),
  note             text             NOT NULL DEFAULT '',
  FOREIGN KEY (htx_code, pond_code) REFERENCES ponds (htx_code, code)
);
CREATE INDEX feedings_pond_day ON feedings (htx_code, pond_code, fed_on);
-- A line is corrected once: a second correction of the same line is refused, also when two arrive together.
CREATE UNIQUE INDEX feedings_one_correction ON feedings (corrects_id) WHERE corrects_id IS NOT NULL;

CREATE TABLE harvests (
  id           uuid             PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code     text             NOT NULL,
  lot_code     text             NOT NULL,
  pond_code    text             NOT NULL,
  harvested_on date             NOT NULL,
  weight_kg    double precision NOT NULL CHECK (weight_kg > 0),
  size_per_kg  integer          NOT NULL CHECK (size_per_kg > 0),
  created_at   timestamptz      NOT NULL DEFAULT now(),
  UNIQUE (htx_code, lot_code),
  FOREIGN KEY (htx_code, pond_code) REFERENCES ponds (htx_code, code)
);
