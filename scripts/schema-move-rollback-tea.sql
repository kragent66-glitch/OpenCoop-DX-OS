-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
--
-- Rolls back migration 20261130120000_app_tea_schema (release 1.31.0): the twenty-eight tea tables go back to schema public
-- and the migration's own row leaves _prisma_migrations, so the 1.30.x web image runs again and `prisma migrate deploy` can apply
-- the migration once more. No row is copied. It leaves the search_path of the migrating role alone: release 1.30.x still needs
-- the bridge ("$user", public, core, app_tea) for its core tables, and only scripts/schema-move-rollback-core.sql resets it.
--
-- Run it with the web and n8n stopped, from a checkout or a release bundle, through the running postgres container (no host
-- psql, no host variables: the container knows POSTGRES_USER, and the database is `agrimarket` as in docker-compose.yml):
--   docker exec -i opentea-postgres sh -c 'psql -U "$POSTGRES_USER" -d agrimarket -v ON_ERROR_STOP=1' < scripts/schema-move-rollback-tea.sql
-- Then switch to the 1.30.x checkout or bundle directory (Hasura reads its metadata from the directory it is started from, so
-- the 1.31.0 metadata over tables back in public would be inconsistent), start that version the way it documents, and restart
-- hasura so it loads the older metadata. To go further back to 1.29.x, run scripts/schema-move-rollback-core.sql next (it
-- refuses while app_tea holds tables, which is why this script comes first).
--
-- One transaction: it either does all of it or nothing. It fails loudly when the tables are not in app_tea (it is meant to
-- run once, after the migration). Schema app_tea is left in place, empty.
\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE app_tea.parcels SET SCHEMA public;
ALTER TABLE app_tea.parcel_crop_cycles SET SCHEMA public;
ALTER TABLE app_tea.journal_entries SET SCHEMA public;
ALTER TABLE app_tea.journal_activities SET SCHEMA public;
ALTER TABLE app_tea.pesticide_products SET SCHEMA public;
ALTER TABLE app_tea.htx_pesticide_labels SET SCHEMA public;
ALTER TABLE app_tea.lots SET SCHEMA public;
ALTER TABLE app_tea.lot_parcels SET SCHEMA public;
ALTER TABLE app_tea.disease_reports SET SCHEMA public;
ALTER TABLE app_tea.disease_labels SET SCHEMA public;
ALTER TABLE app_tea.weather_cache SET SCHEMA public;
ALTER TABLE app_tea.partners SET SCHEMA public;
ALTER TABLE app_tea.leaf_grades SET SCHEMA public;
ALTER TABLE app_tea.daily_leaf_prices SET SCHEMA public;
ALTER TABLE app_tea.fresh_leaf_tickets SET SCHEMA public;
ALTER TABLE app_tea.input_items SET SCHEMA public;
ALTER TABLE app_tea.input_advances SET SCHEMA public;
ALTER TABLE app_tea.settlement_periods SET SCHEMA public;
ALTER TABLE app_tea.member_settlements SET SCHEMA public;
ALTER TABLE app_tea.member_ledger_entries SET SCHEMA public;
ALTER TABLE app_tea.processing_batches SET SCHEMA public;
ALTER TABLE app_tea.processing_batch_outputs SET SCHEMA public;
ALTER TABLE app_tea.lot_batch_sources SET SCHEMA public;
ALTER TABLE app_tea.htx_certificates SET SCHEMA public;
ALTER TABLE app_tea.lot_certificates SET SCHEMA public;
ALTER TABLE app_tea.sales_orders SET SCHEMA public;
ALTER TABLE app_tea.sales_order_lines SET SCHEMA public;
ALTER TABLE app_tea.sales_payments SET SCHEMA public;

DELETE FROM public._prisma_migrations WHERE migration_name = '20261130120000_app_tea_schema';

COMMIT;
