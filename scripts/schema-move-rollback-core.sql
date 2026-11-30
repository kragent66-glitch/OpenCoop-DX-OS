-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
--
-- Rolls back migration 20261130110000_core_schema (release 1.30.0): the eight core tables go back to schema public, the
-- search_path of the migrating role in this database is reset, and the migration's own row leaves _prisma_migrations, so
-- the 1.29.x web image runs again and `prisma migrate deploy` can apply the migration once more. No row is copied.
-- Run it as the role that ran the migration (POSTGRES_USER), with the web and every service that writes stopped:
--   psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -f scripts/schema-move-rollback-core.sql
-- Then start the previous images. One transaction: it either does all of it or nothing, and it fails loudly when the
-- tables are not in core (it is meant to run once, after the migration). Schema core is left in place, empty.
\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE core.htx_profiles SET SCHEMA public;
ALTER TABLE core.htx_memberships SET SCHEMA public;
ALTER TABLE core.households SET SCHEMA public;
ALTER TABLE core.notifications SET SCHEMA public;
ALTER TABLE core.bulletins SET SCHEMA public;
ALTER TABLE core.chat_history SET SCHEMA public;
ALTER TABLE core.fx_rates SET SCHEMA public;
ALTER TABLE core.market_data SET SCHEMA public;

DO $$
BEGIN
  EXECUTE format('ALTER ROLE %I IN DATABASE %I RESET search_path', current_user, current_database());
END $$;

DELETE FROM public._prisma_migrations WHERE migration_name = '20261130110000_core_schema';

COMMIT;
