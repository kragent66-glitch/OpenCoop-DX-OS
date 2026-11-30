-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- The assets MQTT ingest accepts readings for: telemetry.registered_assets (tenant_code, asset_kind, asset_code), asset_kind is
-- the topic segment ("plot", "batch" or a kind a plugin declared in telemetry.asset_kinds). Any domain, or a headless
-- deployment, registers an asset by inserting into telemetry.assets; a plugin does it through the core API. Assets and
-- kinds only become inactive, nothing here is ever deleted. The tea tables (parcels, processing_batches) are added to the view when they exist: platform-init runs
-- this file before and after the Prisma migrations, so the view is rebuilt with the same columns each time. Idempotent.
CREATE SCHEMA IF NOT EXISTS telemetry AUTHORIZATION agrimarket;

CREATE TABLE IF NOT EXISTS telemetry.assets (
  tenant_code text NOT NULL,
  asset_kind  text NOT NULL,
  asset_code  text NOT NULL,
  PRIMARY KEY (tenant_code, asset_kind, asset_code)
);

ALTER TABLE telemetry.assets ADD COLUMN IF NOT EXISTS owner_app      text;
ALTER TABLE telemetry.assets ADD COLUMN IF NOT EXISTS name           text;
ALTER TABLE telemetry.assets ADD COLUMN IF NOT EXISTS attributes     jsonb       NOT NULL DEFAULT '{}';
ALTER TABLE telemetry.assets ADD COLUMN IF NOT EXISTS active         boolean     NOT NULL DEFAULT true;
ALTER TABLE telemetry.assets ADD COLUMN IF NOT EXISTS registered_at  timestamptz NOT NULL DEFAULT now();
ALTER TABLE telemetry.assets ADD COLUMN IF NOT EXISTS deactivated_at timestamptz;

-- One row per kind a plugin declared (spec 4.4); a kind belongs to one app. sensors: [{name, unit, min, max}].
CREATE TABLE IF NOT EXISTS telemetry.asset_kinds (
  kind       text PRIMARY KEY,
  owner_app  text        NOT NULL,
  label_vi   text        NOT NULL,
  ngsi_type  text,
  sensors    jsonb       NOT NULL,
  active     boolean     NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Readings of plugin kinds. No FK, like sensor_readings: readings outlive the asset.
CREATE TABLE IF NOT EXISTS telemetry.asset_readings (
  htx_code    text             NOT NULL,
  asset_kind  text             NOT NULL,
  asset_code  text             NOT NULL,
  sensor      text             NOT NULL,
  ts          timestamptz      NOT NULL,
  value       double precision NOT NULL,
  ingested_at timestamptz      NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, asset_kind, asset_code, sensor, ts)
);
CREATE INDEX IF NOT EXISTS asset_readings_ts_idx ON telemetry.asset_readings (ts);

DO $$
DECLARE
  sql text := 'CREATE OR REPLACE VIEW telemetry.registered_assets AS
    SELECT a.tenant_code, a.asset_kind, a.asset_code FROM telemetry.assets a
    WHERE a.active AND (a.asset_kind IN (''plot'', ''batch'')
      OR EXISTS (SELECT 1 FROM telemetry.asset_kinds k WHERE k.kind = a.asset_kind AND k.active))';
  resolved jsonb := '{}';
  t text;
  s text;
BEGIN
  -- Each table is resolved in the first schema that has it (core, app_tea, public), before and after every wave of moves.
  FOREACH t IN ARRAY ARRAY['parcels', 'processing_batches', 'households', 'htx_profiles'] LOOP
    FOREACH s IN ARRAY ARRAY['core', 'app_tea', 'public'] LOOP
      IF to_regclass(format('%I.%I', s, t)) IS NOT NULL THEN
        resolved := resolved || jsonb_build_object(t, format('%I.%I', s, t));
        EXIT;
      END IF;
    END LOOP;
  END LOOP;
  IF resolved ?& ARRAY['parcels', 'processing_batches', 'households', 'htx_profiles'] THEN
    sql := sql || '
    UNION
    SELECT x.htx_code::text, ''plot''::text, p.parcel_code::text FROM ' || (resolved->>'parcels') || ' p
      JOIN ' || (resolved->>'households') || ' h ON h.id = p.household_id
      JOIN ' || (resolved->>'htx_profiles') || ' x ON x.id = h.htx_profile_id
    UNION
    SELECT x.htx_code::text, ''batch''::text, b.batch_code::text FROM ' || (resolved->>'processing_batches') || ' b
      JOIN ' || (resolved->>'htx_profiles') || ' x ON x.id = b.htx_profile_id';
  END IF;
  EXECUTE sql;
END $$;

ALTER VIEW telemetry.registered_assets OWNER TO agrimarket;

-- Debounce of threshold events (Phase 3, spec 4.4): at most one event per asset, sensor and direction in 15 minutes.
-- Written by dxos-ingest in the same transaction as the reading. Changes all the time, so no audit trigger.
CREATE TABLE IF NOT EXISTS telemetry.alert_state (
  htx_code        text        NOT NULL,
  asset_type      text        NOT NULL,
  asset_code      text        NOT NULL,
  sensor          text        NOT NULL,
  direction       text        NOT NULL CHECK (direction IN ('below', 'above')),
  last_emitted_at timestamptz NOT NULL,
  PRIMARY KEY (htx_code, asset_type, asset_code, sensor, direction)
);
