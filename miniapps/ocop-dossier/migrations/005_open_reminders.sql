-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Runs as role app_ocop_dossier with search_path app_ocop_dossier (dxos install/upgrade, one transaction).
-- Only an open reminder blocks a second one: a document renewed and expiring again can be reminded again.
ALTER TABLE reminders DROP CONSTRAINT reminders_htx_code_dossier_id_kind_doc_key_key;
CREATE UNIQUE INDEX reminders_open ON reminders (htx_code, dossier_id, kind, doc_key) WHERE done_at IS NULL;
CREATE INDEX reminders_dossier ON reminders (htx_code, dossier_id);
