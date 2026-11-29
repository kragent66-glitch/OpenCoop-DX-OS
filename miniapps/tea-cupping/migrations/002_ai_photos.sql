-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Runs as role app_tea_cupping with search_path app_tea_cupping (dxos install/upgrade, one transaction).

-- A session made from an approved AI proposal has no lot code yet (the actor token cannot read the core);
-- the next staff page that reads the core lot list fills it in.
ALTER TABLE sessions DROP CONSTRAINT sessions_lot_code_check;
ALTER TABLE sessions ADD CONSTRAINT sessions_lot_code_check CHECK (length(lot_code) <= 64);

-- The flavour text on the result sheet: the manager's saved text, and a draft (AI or template) waiting for review.
ALTER TABLE sessions
  ADD COLUMN flavor_text text NOT NULL DEFAULT '' CHECK (length(flavor_text) <= 800),
  ADD COLUMN flavor_draft text NOT NULL DEFAULT '' CHECK (length(flavor_draft) <= 800),
  ADD COLUMN flavor_draft_source text NOT NULL DEFAULT '' CHECK (flavor_draft_source IN ('', 'ai', 'mau'));

-- Photos of the sample and scans of paper score cards, re-encoded as JPEG without metadata before they get here.
CREATE TABLE photos (
  htx_code text NOT NULL,
  session_id bigint NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  kind text NOT NULL CHECK (kind IN ('canh_kho', 'nuoc_tra', 'ba_tra', 'phieu_giay')),
  caption text NOT NULL DEFAULT '' CHECK (length(caption) <= 120),
  data bytea NOT NULL CHECK (octet_length(data) <= 1500000),
  width int NOT NULL CHECK (width BETWEEN 1 AND 1600),
  height int NOT NULL CHECK (height BETWEEN 1 AND 1600),
  uploaded_by text NOT NULL,
  uploaded_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, id),
  FOREIGN KEY (htx_code, session_id) REFERENCES sessions (htx_code, id) ON DELETE CASCADE
);
CREATE INDEX photos_session ON photos (htx_code, session_id);
