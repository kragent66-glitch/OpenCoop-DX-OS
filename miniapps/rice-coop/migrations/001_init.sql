-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Tables of the rice-coop plugin. Every table has htx_code (the CLI checks it) and every query filters by it.
-- The migration runs with search_path set to the app's schema, so the names are not qualified.

CREATE TABLE plots (
  htx_code          text        NOT NULL,
  code              text        NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$'),
  name              text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  household_id      text        NULL,  -- core.households.id, checked through Hasura when saved; no FK
  household_user_id text        NULL,
  area_m2           integer     NOT NULL DEFAULT 0 CHECK (area_m2 >= 0),
  awd_enrolled      boolean     NOT NULL DEFAULT false,
  rotation          text        NOT NULL DEFAULT 'RICE_ONLY' CHECK (rotation IN ('RICE_ONLY', 'RICE_SHRIMP')),
  shrimp_pond_code  text        NULL CHECK (shrimp_pond_code IS NULL OR shrimp_pond_code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$'),  -- shrimp-farm ponds.code, reference only
  active            boolean     NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, code),
  CHECK (rotation = 'RICE_SHRIMP' OR shrimp_pond_code IS NULL)
);

CREATE TABLE seasons (
  htx_code   text        NOT NULL,
  code       text        NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name       text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  sow_from   date        NOT NULL,
  sow_to     date        NOT NULL,
  status     text        NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, code),
  CHECK (sow_to >= sow_from)
);

CREATE TABLE plantings (
  htx_code           text        NOT NULL,
  season_code        text        NOT NULL,
  plot_code          text        NOT NULL,
  variety            text        NOT NULL CHECK (char_length(variety) BETWEEN 1 AND 60),
  duration_days      integer     NOT NULL CHECK (duration_days BETWEEN 80 AND 150),
  sowed_on           date        NOT NULL,
  shrimp_season_code text        NULL CHECK (shrimp_season_code IS NULL OR char_length(shrimp_season_code) BETWEEN 1 AND 40),  -- shrimp-farm crop_plans.season_code, reference only
  created_by_sub     text        NOT NULL,
  created_by_name    text        NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, season_code, plot_code),
  FOREIGN KEY (htx_code, season_code) REFERENCES seasons (htx_code, code),
  FOREIGN KEY (htx_code, plot_code) REFERENCES plots (htx_code, code)
);

CREATE TABLE stages (
  htx_code    text NOT NULL,
  season_code text NOT NULL,
  plot_code   text NOT NULL,
  stage       text NOT NULL CHECK (stage IN ('SOWING', 'TILLERING', 'PANICLE', 'FLOWERING', 'RIPENING', 'HARVEST')),
  planned_on  date NOT NULL,
  done_on     date NULL,
  PRIMARY KEY (htx_code, season_code, plot_code, stage),
  FOREIGN KEY (htx_code, season_code, plot_code) REFERENCES plantings (htx_code, season_code, plot_code)
);
CREATE INDEX stages_due ON stages (htx_code, planned_on) WHERE done_on IS NULL;

CREATE TABLE input_logs (
  id               uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code         text          NOT NULL,
  season_code      text          NOT NULL,
  plot_code        text          NOT NULL,
  applied_on       date          NOT NULL,
  kind             text          NOT NULL CHECK (kind IN ('SEED', 'FERTILIZER', 'PESTICIDE', 'OTHER')),
  product          text          NOT NULL CHECK (char_length(product) BETWEEN 1 AND 120),
  amount           numeric(12,3) NOT NULL CHECK (amount > 0),
  unit             text          NOT NULL CHECK (unit IN ('kg', 'g', 'l', 'ml')),
  recorded_by_sub  text          NOT NULL,
  recorded_by_name text          NOT NULL,
  created_at       timestamptz   NOT NULL DEFAULT now(),
  FOREIGN KEY (htx_code, season_code, plot_code) REFERENCES plantings (htx_code, season_code, plot_code)
);

CREATE TABLE water_readings (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code         text        NOT NULL,
  plot_code        text        NOT NULL,
  measured_on      date        NOT NULL,
  level_cm         integer     NOT NULL CHECK (level_cm BETWEEN -50 AND 50),
  photo_key        text        NULL,  -- key in the core's file store; shown only once the scanner found it clean
  source           text        NOT NULL CHECK (source IN ('form', 'message')),
  recorded_by_sub  text        NOT NULL,
  recorded_by_name text        NOT NULL,
  approved_by_sub  text        NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (htx_code, plot_code, measured_on),
  CHECK ((source = 'message') = (approved_by_sub IS NOT NULL)),
  FOREIGN KEY (htx_code, plot_code) REFERENCES plots (htx_code, code)
);

CREATE TABLE harvest_lots (
  htx_code         text         NOT NULL,
  lot_code         text         NOT NULL,
  season_code      text         NOT NULL,
  plot_code        text         NOT NULL,
  harvested_on     date         NOT NULL,
  weight_kg        integer      NOT NULL CHECK (weight_kg BETWEEN 1 AND 200000),
  moisture_pct     numeric(4,1) NULL CHECK (moisture_pct BETWEEN 5 AND 40),
  recorded_by_sub  text         NOT NULL,
  recorded_by_name text         NOT NULL,
  created_at       timestamptz  NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, lot_code),
  FOREIGN KEY (htx_code, season_code, plot_code) REFERENCES plantings (htx_code, season_code, plot_code)
);
