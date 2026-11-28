-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- The assets MQTT ingest accepts readings for: telemetry.registered_assets (tenant_code, asset_kind, asset_code), asset_kind is
-- the topic segment ("plot" or "batch"). Any domain, or a headless deployment, registers an asset by inserting into
-- telemetry.assets. The tea tables (parcels, processing_batches) are added to the view when they exist: platform-init runs
-- this file before and after the Prisma migrations, so the view is rebuilt with the same columns each time. Idempotent.
CREATE SCHEMA IF NOT EXISTS telemetry AUTHORIZATION agrimarket;

CREATE TABLE IF NOT EXISTS telemetry.assets (
  tenant_code text NOT NULL,
  asset_kind  text NOT NULL,
  asset_code  text NOT NULL,
  PRIMARY KEY (tenant_code, asset_kind, asset_code)
);

DO $$
DECLARE
  sql text := 'CREATE OR REPLACE VIEW telemetry.registered_assets AS
    SELECT tenant_code, asset_kind, asset_code FROM telemetry.assets';
BEGIN
  IF to_regclass('public.parcels') IS NOT NULL AND to_regclass('public.processing_batches') IS NOT NULL THEN
    sql := sql || '
    UNION
    SELECT x.htx_code::text, ''plot''::text, p.parcel_code::text FROM public.parcels p
      JOIN public.households h ON h.id = p.household_id
      JOIN public.htx_profiles x ON x.id = h.htx_profile_id
    UNION
    SELECT x.htx_code::text, ''batch''::text, b.batch_code::text FROM public.processing_batches b
      JOIN public.htx_profiles x ON x.id = b.htx_profile_id';
  END IF;
  EXECUTE sql;
END $$;

ALTER VIEW telemetry.registered_assets OWNER TO agrimarket;
