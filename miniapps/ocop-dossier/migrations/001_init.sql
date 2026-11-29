-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Runs as role app_ocop_dossier with search_path app_ocop_dossier (dxos install, one transaction).
CREATE TABLE dossiers (
  htx_code text NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  product_name text NOT NULL CHECK (length(product_name) BETWEEN 1 AND 120),
  dossier_type text NOT NULL CHECK (dossier_type IN ('lan_dau','danh_gia_lai','nang_hang')),
  deadline date NOT NULL,
  criteria_version text NOT NULL DEFAULT 'qd-26-2026',
  story text NOT NULL DEFAULT '' CHECK (length(story) <= 5000),
  snapshot jsonb, snapshot_at timestamptz, snapshot_by text,
  score_locked_at timestamptz, score_locked_by text,
  finalised_at timestamptz, finalised_by text,
  created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, id),
  CHECK (finalised_at IS NULL OR score_locked_at IS NOT NULL)
);

CREATE TABLE documents (
  htx_code text NOT NULL, dossier_id bigint NOT NULL, doc_key text NOT NULL,
  has_doc boolean NOT NULL DEFAULT false,
  number text NOT NULL DEFAULT '' CHECK (length(number) <= 80),
  issued_on date, expires_on date,
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  updated_by text, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, dossier_id, doc_key),
  FOREIGN KEY (htx_code, dossier_id) REFERENCES dossiers (htx_code, id) ON DELETE CASCADE,
  CHECK (expires_on IS NULL OR issued_on IS NULL OR expires_on >= issued_on)
);

CREATE TABLE scores (
  htx_code text NOT NULL, dossier_id bigint NOT NULL, criterion_code text NOT NULL,
  points integer NOT NULL CHECK (points >= 0),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  updated_by text, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, dossier_id, criterion_code),
  FOREIGN KEY (htx_code, dossier_id) REFERENCES dossiers (htx_code, id) ON DELETE CASCADE
);
