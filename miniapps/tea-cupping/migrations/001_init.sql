-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Runs as role app_tea_cupping with search_path app_tea_cupping (dxos install, one transaction).
-- Raw scores are half-point integers: 2..10 stand for 1,0..5,0, so no float is ever stored.
CREATE TABLE sessions (
  htx_code text NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  lot_id text NOT NULL,                       -- core lots.id
  lot_code text NOT NULL CHECK (length(lot_code) BETWEEN 1 AND 64),
  product text NOT NULL DEFAULT '' CHECK (length(product) <= 120),   -- core lots.commodity at creation
  batch_code text NOT NULL DEFAULT '' CHECK (length(batch_code) <= 64), -- typed by hand (core batches not readable yet)
  check_type text NOT NULL CHECK (check_type IN ('dau_me','truoc_dong_tui','dinh_ky')),
  tea_grams numeric(4,1) NOT NULL DEFAULT 3.0 CHECK (tea_grams > 0 AND tea_grams <= 50),
  water_ml integer NOT NULL DEFAULT 150 CHECK (water_ml BETWEEN 50 AND 1000),
  water_temp_c integer NOT NULL DEFAULT 85 CHECK (water_temp_c BETWEEN 60 AND 100),
  steep_seconds integer NOT NULL DEFAULT 300 CHECK (steep_seconds BETWEEN 30 AND 1800),
  water_source text NOT NULL DEFAULT '' CHECK (length(water_source) <= 120),
  blind boolean NOT NULL DEFAULT false,
  cupped_on date NOT NULL,
  locked_at timestamptz, locked_by text,
  summary text NOT NULL DEFAULT '' CHECK (length(summary) <= 2000),   -- the manager's closing remark
  published_at timestamptz, published_by text,
  public_code text UNIQUE CHECK (public_code ~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{10}$'),
  share_with_farmers boolean NOT NULL DEFAULT false,
  created_by text NOT NULL, created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, id),
  CHECK (published_at IS NULL OR locked_at IS NOT NULL),
  CHECK (published_at IS NULL OR public_code IS NOT NULL)
);
CREATE INDEX sessions_htx_lot ON sessions (htx_code, lot_id);
CREATE INDEX sessions_htx_product_day ON sessions (htx_code, product, cupped_on);

CREATE TABLE cards (
  htx_code text NOT NULL, session_id bigint NOT NULL,
  judge_sub text NOT NULL, judge_name text NOT NULL DEFAULT '' CHECK (length(judge_name) <= 120),
  appearance smallint NOT NULL CHECK (appearance BETWEEN 2 AND 10),
  liquor smallint NOT NULL CHECK (liquor BETWEEN 2 AND 10),
  aroma smallint NOT NULL CHECK (aroma BETWEEN 2 AND 10),
  taste smallint NOT NULL CHECK (taste BETWEEN 2 AND 10),
  tags text[] NOT NULL DEFAULT '{}',
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, session_id, judge_sub),
  FOREIGN KEY (htx_code, session_id) REFERENCES sessions (htx_code, id) ON DELETE CASCADE
);
