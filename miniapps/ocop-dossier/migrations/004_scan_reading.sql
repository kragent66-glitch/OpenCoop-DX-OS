-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Runs as role app_ocop_dossier with search_path app_ocop_dossier (dxos install/upgrade, one transaction).
-- What was read on a scan (suggestions for the document form; only a person's save writes them into documents).
ALTER TABLE scans
  ADD COLUMN read_status text NOT NULL DEFAULT '' CHECK (read_status IN ('', 'found', 'none', 'failed')),
  ADD COLUMN read_number text NOT NULL DEFAULT '' CHECK (length(read_number) <= 80),
  ADD COLUMN read_issued date,
  ADD COLUMN read_expires date;
