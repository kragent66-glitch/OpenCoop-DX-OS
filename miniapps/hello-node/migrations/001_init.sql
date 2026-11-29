-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- The app's own table: one row per call of the n8n workflow (see workflows/ping.json). Every table has htx_code (the CLI checks it).
CREATE TABLE hook_calls (
  id        serial PRIMARY KEY,
  htx_code  text        NOT NULL DEFAULT '-',  -- a webhook call carries no cooperative
  called_at timestamptz NOT NULL DEFAULT now()
);
