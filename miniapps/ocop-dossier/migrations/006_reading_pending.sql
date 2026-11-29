-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Runs as role app_ocop_dossier with search_path app_ocop_dossier (dxos install/upgrade, one transaction).
-- A scan being read after the upload has answered.
ALTER TABLE scans DROP CONSTRAINT scans_read_status_check;
ALTER TABLE scans ADD CONSTRAINT scans_read_status_check CHECK (read_status IN ('', 'pending', 'found', 'none', 'failed'));
