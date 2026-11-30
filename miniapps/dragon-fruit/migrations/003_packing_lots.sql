-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Part 3 of the dragon-fruit plugin: packing batches (one market each, mass balance), the tickets they hold, export
-- lots (one per batch, behind the PUC & PHC gate) and the settings of a cooperative (spec, sections 3.2 to 3.5).

-- One row per cooperative; a missing row means the defaults.
CREATE TABLE htx_settings (
  htx_code                text         NOT NULL PRIMARY KEY,
  shrinkage_threshold_pct numeric(5,2) NOT NULL DEFAULT 8 CHECK (shrinkage_threshold_pct BETWEEN 0 AND 100),
  updated_at              timestamptz  NOT NULL DEFAULT now()
);

-- kg_in is the sum of the tickets of the batch, computed when the batch is made; kg_out never exceeds it.
CREATE TABLE packing_batches (
  id               uuid             NOT NULL DEFAULT gen_random_uuid(),
  htx_code         text             NOT NULL,
  facility_id      uuid,
  market_code      text             NOT NULL,
  packed_on        date             NOT NULL,
  kg_in            double precision NOT NULL CHECK (kg_in > 0),
  kg_out           double precision NOT NULL CHECK (kg_out > 0),
  box_count        integer          NOT NULL CHECK (box_count BETWEEN 1 AND 1000000),
  box_spec         text             NOT NULL DEFAULT '' CHECK (length(box_spec) <= 60),
  shrinkage_pct    double precision NOT NULL CHECK (shrinkage_pct BETWEEN 0 AND 100),
  shrinkage_reason text             NOT NULL DEFAULT '' CHECK (length(shrinkage_reason) <= 200),
  created_by_sub   text             NOT NULL,
  created_at       timestamptz      NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, id),
  FOREIGN KEY (htx_code, facility_id) REFERENCES packing_facilities (htx_code, id),
  FOREIGN KEY (htx_code, market_code) REFERENCES export_markets (htx_code, code),
  CHECK (kg_out <= kg_in)
);
CREATE INDEX packing_batches_day ON packing_batches (htx_code, packed_on);

-- A ticket goes into one batch only, ever.
CREATE TABLE batch_tickets (
  htx_code  text NOT NULL,
  batch_id  uuid NOT NULL,
  ticket_id uuid NOT NULL,
  PRIMARY KEY (htx_code, batch_id, ticket_id),
  UNIQUE (htx_code, ticket_id),
  FOREIGN KEY (htx_code, batch_id) REFERENCES packing_batches (htx_code, id),
  FOREIGN KEY (htx_code, ticket_id) REFERENCES intake_tickets (htx_code, id)
);

-- The lot of a batch. The codes are copied when the lot is made, so a later change of a code never changes what the
-- lot was shipped with. qr_token is the random part of the public trace address.
CREATE TABLE export_lots (
  id                 uuid        NOT NULL DEFAULT gen_random_uuid(),
  htx_code           text        NOT NULL,
  lot_code           text        NOT NULL,
  batch_id           uuid        NOT NULL,
  market_code        text        NOT NULL,
  puc_codes_snapshot text[]      NOT NULL DEFAULT '{}',
  phc_code_snapshot  text        NOT NULL DEFAULT '',
  cold_room_code     text        NOT NULL DEFAULT '',
  qr_token           text        NOT NULL CHECK (qr_token ~ '^[0-9a-f]{32}$'),
  created_by_sub     text        NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, id),
  UNIQUE (htx_code, lot_code),
  UNIQUE (htx_code, batch_id),
  UNIQUE (qr_token),
  FOREIGN KEY (htx_code, batch_id) REFERENCES packing_batches (htx_code, id),
  FOREIGN KEY (htx_code, market_code) REFERENCES export_markets (htx_code, code)
);

-- The last lot number of a cooperative on a day: DF-<htx>-<YYYYMMDD>-<seq>. The upsert takes the row lock, so two lots
-- made at the same moment never get the same number.
CREATE TABLE lot_day_counters (
  htx_code text    NOT NULL,
  lot_day  date    NOT NULL,
  last_seq integer NOT NULL CHECK (last_seq >= 1),
  PRIMARY KEY (htx_code, lot_day)
);

-- A ticket that went into a batch is fixed: it can no longer be changed, voided or deleted (spec, section 3.5).
CREATE FUNCTION intake_tickets_refuse_packed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM batch_tickets b WHERE b.htx_code = OLD.htx_code AND b.ticket_id = OLD.id) THEN
    RAISE EXCEPTION 'intake ticket % is in a packing batch and cannot change', OLD.id USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER intake_tickets_packed_fixed BEFORE UPDATE OR DELETE ON intake_tickets
  FOR EACH ROW EXECUTE FUNCTION intake_tickets_refuse_packed();

-- Batches, their tickets and lots are records of what was shipped: never changed or deleted.
CREATE FUNCTION shipping_records_refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'P0001';
END;
$$;
CREATE TRIGGER packing_batches_append_only BEFORE UPDATE OR DELETE ON packing_batches
  FOR EACH ROW EXECUTE FUNCTION shipping_records_refuse_change();
CREATE TRIGGER batch_tickets_append_only BEFORE UPDATE OR DELETE ON batch_tickets
  FOR EACH ROW EXECUTE FUNCTION shipping_records_refuse_change();
CREATE TRIGGER export_lots_append_only BEFORE UPDATE OR DELETE ON export_lots
  FOR EACH ROW EXECUTE FUNCTION shipping_records_refuse_change();
