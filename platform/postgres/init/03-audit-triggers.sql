-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Row-level audit capture on business tables (idempotent; tables are attached only once they exist).
-- Personal data never enters the audit trail: the stored JSON carries a marker instead (the hash covers the redacted payload,
-- so verify_chain stays valid). Idempotent: an already redacted value is replaced by the same marker.
CREATE OR REPLACE FUNCTION audit.redact_row(tbl text, row_data jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE k text;
BEGIN
  IF row_data IS NULL OR tbl IS DISTINCT FROM 'households' THEN RETURN row_data; END IF;
  FOREACH k IN ARRAY ARRAY['phone','address','bank_bin','bank_account','bank_account_name'] LOOP
    IF row_data ->> k IS NOT NULL THEN row_data := jsonb_set(row_data, ARRAY[k], '"<redacted>"'::jsonb); END IF;
  END LOOP;
  RETURN row_data;
END $$;

CREATE OR REPLACE FUNCTION audit.capture_row() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_old jsonb := CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) END;
  v_new jsonb := CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) END;
  v_changed jsonb;
BEGIN
  IF TG_TABLE_NAME = 'households' THEN
    -- Which personal fields changed, by name only (computed from the raw values before they are redacted).
    IF TG_OP = 'UPDATE' THEN
      SELECT coalesce(jsonb_agg(k ORDER BY ord), '[]'::jsonb) INTO v_changed
        FROM unnest(ARRAY['phone','address','bank_bin','bank_account','bank_account_name']) WITH ORDINALITY AS f(k, ord)
       WHERE v_old -> k IS DISTINCT FROM v_new -> k;
    END IF;
    v_old := audit.redact_row(TG_TABLE_NAME, v_old);
    v_new := audit.redact_row(TG_TABLE_NAME, v_new);
    IF TG_OP = 'UPDATE' THEN v_new := v_new || jsonb_build_object('_redacted_changed', v_changed);
    ELSIF TG_OP = 'DELETE' THEN v_old := v_old || jsonb_build_object('_redacted_changed', '[]'::jsonb);
    END IF;
  END IF;
  PERFORM audit.append_event('db', TG_TABLE_NAME, TG_OP, coalesce(NEW.id, OLD.id)::text, audit.current_actor(), v_old, v_new);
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
