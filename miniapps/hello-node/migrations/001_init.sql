-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- The app's own table. This sample has no dependency and does not query it; the migration shows how a plugin gets its schema. Every table has htx_code (the CLI checks it).
CREATE TABLE hook_calls (
  id        serial PRIMARY KEY,
  htx_code  text        NOT NULL DEFAULT '-',  -- a webhook call carries no cooperative
  called_at timestamptz NOT NULL DEFAULT now()
);
