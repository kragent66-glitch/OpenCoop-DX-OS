-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Phase 2, wave 1: the eight core tables move from schema public to schema core. ALTER TABLE ... SET SCHEMA changes
-- metadata only: rows, indexes, foreign keys, triggers, owned sequences and grants go with the table, and the audit
-- triggers and telemetry.registered_assets refer to the tables by OID. Enums stay in public.
-- Rollback: scripts/schema-move-rollback-core.sql.
CREATE SCHEMA IF NOT EXISTS core;

ALTER TABLE public.htx_profiles SET SCHEMA core;
ALTER TABLE public.htx_memberships SET SCHEMA core;
ALTER TABLE public.households SET SCHEMA core;
ALTER TABLE public.notifications SET SCHEMA core;
ALTER TABLE public.bulletins SET SCHEMA core;
ALTER TABLE public.chat_history SET SCHEMA core;
ALTER TABLE public.fx_rates SET SCHEMA core;
ALTER TABLE public.market_data SET SCHEMA core;

-- Bridge: every statement of the core services names its tables without a schema. Set on the role that runs this
-- migration (the role every core service connects as), in this database only, so the app_<id> roles of mini-apps
-- inherit nothing. A connection opened before this keeps its old path until it reconnects.
DO $$
BEGIN
  EXECUTE format('ALTER ROLE %I IN DATABASE %I SET search_path = "$user", public, core, app_tea', current_user, current_database());
END $$;

REVOKE ALL ON SCHEMA core FROM PUBLIC;
