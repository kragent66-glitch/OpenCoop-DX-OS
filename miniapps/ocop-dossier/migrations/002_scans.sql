-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Runs as role app_ocop_dossier with search_path app_ocop_dossier (dxos install/upgrade, one transaction).
-- Scans of the Block B documents: photos re-encoded as JPEG without metadata, or PDF files kept as uploaded.
CREATE TABLE scans (
  htx_code text NOT NULL,
  dossier_id bigint NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  doc_key text NOT NULL,
  file_type text NOT NULL CHECK (file_type IN ('jpeg', 'pdf')),
  filename text NOT NULL DEFAULT '' CHECK (length(filename) <= 120),
  data bytea NOT NULL CHECK (octet_length(data) <= 5242880),
  width int CHECK (width BETWEEN 1 AND 2000),
  height int CHECK (height BETWEEN 1 AND 2000),
  uploaded_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, id),
  FOREIGN KEY (htx_code, dossier_id, doc_key) REFERENCES documents (htx_code, dossier_id, doc_key) ON DELETE CASCADE,
  CHECK ((file_type = 'jpeg') = (width IS NOT NULL AND height IS NOT NULL))
);
CREATE INDEX scans_dossier ON scans (htx_code, dossier_id, doc_key);
