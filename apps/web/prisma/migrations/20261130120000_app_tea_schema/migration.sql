-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Phase 2, wave 2: the twenty-eight tea tables move from schema public to schema app_tea. ALTER TABLE ... SET SCHEMA changes
-- metadata only: rows, indexes, foreign keys, triggers, owned sequences and grants go with the table, and the audit
-- triggers and telemetry.registered_assets refer to the tables by OID. Enums and the two *_refuse_change functions stay in public.
-- Rollback: scripts/schema-move-rollback-tea.sql.
CREATE SCHEMA IF NOT EXISTS app_tea;

ALTER TABLE public.parcels SET SCHEMA app_tea;
ALTER TABLE public.parcel_crop_cycles SET SCHEMA app_tea;
ALTER TABLE public.journal_entries SET SCHEMA app_tea;
ALTER TABLE public.journal_activities SET SCHEMA app_tea;
ALTER TABLE public.pesticide_products SET SCHEMA app_tea;
ALTER TABLE public.htx_pesticide_labels SET SCHEMA app_tea;
ALTER TABLE public.lots SET SCHEMA app_tea;
ALTER TABLE public.lot_parcels SET SCHEMA app_tea;
ALTER TABLE public.disease_reports SET SCHEMA app_tea;
ALTER TABLE public.disease_labels SET SCHEMA app_tea;
ALTER TABLE public.weather_cache SET SCHEMA app_tea;
ALTER TABLE public.partners SET SCHEMA app_tea;
ALTER TABLE public.leaf_grades SET SCHEMA app_tea;
ALTER TABLE public.daily_leaf_prices SET SCHEMA app_tea;
ALTER TABLE public.fresh_leaf_tickets SET SCHEMA app_tea;
ALTER TABLE public.input_items SET SCHEMA app_tea;
ALTER TABLE public.input_advances SET SCHEMA app_tea;
ALTER TABLE public.settlement_periods SET SCHEMA app_tea;
ALTER TABLE public.member_settlements SET SCHEMA app_tea;
ALTER TABLE public.member_ledger_entries SET SCHEMA app_tea;
ALTER TABLE public.processing_batches SET SCHEMA app_tea;
ALTER TABLE public.processing_batch_outputs SET SCHEMA app_tea;
ALTER TABLE public.lot_batch_sources SET SCHEMA app_tea;
ALTER TABLE public.htx_certificates SET SCHEMA app_tea;
ALTER TABLE public.lot_certificates SET SCHEMA app_tea;
ALTER TABLE public.sales_orders SET SCHEMA app_tea;
ALTER TABLE public.sales_order_lines SET SCHEMA app_tea;
ALTER TABLE public.sales_payments SET SCHEMA app_tea;

-- Bridge: the same statement as wave 1, repeated unchanged so an install that skipped nothing ends with the same setting.
DO $$
BEGIN
  EXECUTE format('ALTER ROLE %I IN DATABASE %I SET search_path = "$user", public, core, app_tea', current_user, current_database());
END $$;

REVOKE ALL ON SCHEMA app_tea FROM PUBLIC;
