-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
CREATE TABLE hook_calls (
  id        serial PRIMARY KEY,
  htx_code  text        NOT NULL DEFAULT '-',  -- a hook call carries no cooperative
  called_at timestamptz NOT NULL DEFAULT now()
);
