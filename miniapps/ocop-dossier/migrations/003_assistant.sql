-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Runs as role app_ocop_dossier with search_path app_ocop_dossier (dxos install/upgrade, one transaction).

-- The product story drafted by AI (or by the template when the model does not answer), waiting for a person to edit it.
ALTER TABLE dossiers
  ADD COLUMN story_draft text NOT NULL DEFAULT '' CHECK (length(story_draft) <= 5000),
  ADD COLUMN story_draft_source text NOT NULL DEFAULT '' CHECK (story_draft_source IN ('', 'ai', 'mau'));

-- Reminders the manager accepted from the platform assistant (dossier.remind): a to-do list on the dossier.
CREATE TABLE reminders (
  htx_code text NOT NULL,
  dossier_id bigint NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  kind text NOT NULL CHECK (kind IN ('deadline_45', 'deadline_15', 'doc_expired', 'doc_expiring')),
  doc_key text NOT NULL DEFAULT '' CHECK (length(doc_key) <= 40),
  text text NOT NULL CHECK (length(text) BETWEEN 1 AND 500),
  approved_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz,
  done_by text,
  PRIMARY KEY (htx_code, id),
  UNIQUE (htx_code, dossier_id, kind, doc_key),
  FOREIGN KEY (htx_code, dossier_id) REFERENCES dossiers (htx_code, id) ON DELETE CASCADE
);
