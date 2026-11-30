-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
--
-- Rolls back migration 20261130110000_core_schema (release 1.30.0): the eight core tables go back to schema public, the
-- search_path of the migrating role in this database is reset, and the migration's own row leaves _prisma_migrations, so
-- the 1.29.x web image runs again and `prisma migrate deploy` can apply the migration once more. No row is copied.
--
-- Run it with the web and n8n stopped, from a checkout or a release bundle, through the running postgres container (no host
-- psql, no host variables: the container knows POSTGRES_USER, and the database is `agrimarket` as in docker-compose.yml):
--   docker exec -i opentea-postgres sh -c 'psql -U "$POSTGRES_USER" -d agrimarket -v ON_ERROR_STOP=1' < scripts/schema-move-rollback-core.sql
-- Then switch to the 1.29.x checkout or bundle directory (Hasura reads its metadata from the directory it is started from,
-- so the 1.30.0 metadata over tables back in public would be inconsistent), start that version the way it documents, and
-- restart hasura so it loads the older metadata.
--
-- One transaction: it either does all of it or nothing. It fails loudly when the tables are not in core (it is meant to run
-- once, after the migration) and refuses while schema app_tea holds tables: wave 2 (1.31.0) must be rolled back first,
-- because this script resets the whole search_path of the role. Schema core is left in place and is not empty: the tables of the event box (core.outbox and its three siblings, made by
-- init/15-core-outbox.sql, not by the migration) stay in it, with core.emit_event. They are harmless to 1.29 and 1.30 (nothing there
-- reads them) and the next migrate and platform-init find them as they were.
\set ON_ERROR_STOP on
BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'app_tea') THEN
    RAISE EXCEPTION 'schema app_tea still holds tables: roll back wave 2 (1.31.0) first';
  END IF;
END $$;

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
