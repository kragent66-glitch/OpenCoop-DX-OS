-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- v2.0 phase 1: the industry pack an app belongs to (manifest `pack`). The App Store reads it, so it must exist after
-- `migrate` as well as after platform-init (06-app-store.sql adds the same column). Guarded: platform-init owns the
-- table, and a database without it (a bare test database) is left alone.
DO $$
BEGIN
  IF to_regclass('platform.app_catalog') IS NOT NULL THEN
    ALTER TABLE platform.app_catalog ADD COLUMN IF NOT EXISTS pack text NULL;
  END IF;
END $$;
