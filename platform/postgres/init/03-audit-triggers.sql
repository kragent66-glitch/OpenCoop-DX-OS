-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Row-level audit capture on business tables (idempotent; tables are attached only once they exist).
CREATE OR REPLACE FUNCTION audit.capture_row() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM audit.append_event(
    'db', TG_TABLE_NAME, TG_OP, coalesce(NEW.id, OLD.id)::text, audit.current_actor(),
    CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) END,
    CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) END);
  RETURN NULL;
END $$;

DO $$
DECLARE t text; s text;
BEGIN
  FOREACH t IN ARRAY ARRAY['htx_profiles','households','parcels','parcel_crop_cycles','journal_entries',
                           'journal_activities','lots','lot_parcels','disease_reports','htx_memberships',
                           'pesticide_products','htx_pesticide_labels',
                           'leaf_grades','daily_leaf_prices','fresh_leaf_tickets',
                           'input_items','input_advances','settlement_periods','member_settlements','member_ledger_entries',
                           'processing_batches','processing_batch_outputs','lot_batch_sources',
                           'sales_orders','sales_order_lines','sales_payments',
                           'htx_certificates','lot_certificates','disease_labels'] LOOP
    -- The table is found in the first schema that has it (core, app_tea, public), so this file is right before the
    -- migrations, after each wave that moves tables, and on every later platform-up.
    FOREACH s IN ARRAY ARRAY['core','app_tea','public'] LOOP
      IF to_regclass(format('%I.%I', s, t)) IS NOT NULL THEN
        EXECUTE format('CREATE OR REPLACE TRIGGER dxos_audit_row AFTER INSERT OR UPDATE OR DELETE ON %I.%I '
                       'FOR EACH ROW EXECUTE FUNCTION audit.capture_row()', s, t);
        EXIT;
      END IF;
    END LOOP;
  END LOOP;
END $$;
