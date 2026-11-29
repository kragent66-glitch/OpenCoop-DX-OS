-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Runs as role app_workshop_hygiene with search_path app_workshop_hygiene (dxos install, one transaction).
-- The ledger tables (hygiene_logs, hygiene_items, remediations, scale_checks, calibrations, maintenance) are append-only:
-- a trigger refuses UPDATE and DELETE; a wrong entry is fixed by a new row whose corrects_id points at the old one.

CREATE TABLE settings (
  htx_code text PRIMARY KEY,
  quick_check_days int NOT NULL DEFAULT 7 CHECK (quick_check_days IN (1, 7)),
  farmer_scale_view boolean NOT NULL DEFAULT false,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE areas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code text NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  sort int NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  UNIQUE (htx_code, name),
  UNIQUE (id, htx_code)
);

CREATE TABLE equipment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code text NOT NULL,
  code text NOT NULL CHECK (char_length(code) BETWEEN 1 AND 30),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  kind text NOT NULL CHECK (kind IN ('can_thu_mua', 'can_dong_goi', 'may_sao', 'may_vo', 'may_say', 'may_dong_tui', 'khac')),
  area_id uuid,
  scale_type text CHECK (scale_type IN ('co', 'dien_tu')),
  max_kg numeric(8,2) CHECK (max_kg > 0),
  tolerance_g int CHECK (tolerance_g BETWEEN 1 AND 10000),
  calibration_months int CHECK (calibration_months BETWEEN 1 AND 36),
  maintenance_days int CHECK (maintenance_days BETWEEN 1 AND 365),
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 300),
  active boolean NOT NULL DEFAULT true,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (htx_code, code),
  UNIQUE (id, htx_code),
  FOREIGN KEY (area_id, htx_code) REFERENCES areas (id, htx_code),
  -- a scale needs its type, capacity, tolerance and calibration cycle; a machine needs its maintenance cycle
  CHECK ((kind IN ('can_thu_mua', 'can_dong_goi')) =
         (scale_type IS NOT NULL AND max_kg IS NOT NULL AND tolerance_g IS NOT NULL AND calibration_months IS NOT NULL)),
  CHECK (kind IN ('can_thu_mua', 'can_dong_goi', 'khac') OR maintenance_days IS NOT NULL)
);

CREATE TABLE hygiene_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code text NOT NULL,
  work_date date NOT NULL,
  shift text NOT NULL CHECK (shift IN ('sang', 'chieu', 'toi')),
  phase text NOT NULL CHECK (phase IN ('dau_ca', 'cuoi_ca')),
  batch_code text NOT NULL DEFAULT '' CHECK (char_length(batch_code) <= 40),
  checklist_version text NOT NULL DEFAULT 'v1',
  corrects_id uuid,
  correction_reason text NOT NULL DEFAULT '' CHECK (char_length(correction_reason) <= 300),
  signed_by text NOT NULL,
  signed_name text NOT NULL,
  signed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, htx_code),
  UNIQUE (corrects_id),
  FOREIGN KEY (corrects_id, htx_code) REFERENCES hygiene_logs (id, htx_code),
  CHECK (corrects_id IS NULL OR correction_reason <> '')
);
-- one original per day + shift + start/end of shift
CREATE UNIQUE INDEX hygiene_logs_one_original ON hygiene_logs (htx_code, work_date, shift, phase) WHERE corrects_id IS NULL;
CREATE INDEX hygiene_logs_day ON hygiene_logs (htx_code, work_date);

CREATE TABLE hygiene_items (
  htx_code text NOT NULL,
  log_id uuid NOT NULL,
  item_key text NOT NULL,
  result text NOT NULL CHECK (result IN ('dat', 'khong_dat', 'khong_ap_dung')),
  corrective_action text NOT NULL DEFAULT '' CHECK (char_length(corrective_action) <= 500),
  PRIMARY KEY (log_id, item_key),
  FOREIGN KEY (log_id, htx_code) REFERENCES hygiene_logs (id, htx_code),
  CHECK (result <> 'khong_dat' OR corrective_action <> '')
);

CREATE TABLE remediations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code text NOT NULL,
  log_id uuid NOT NULL,
  item_key text NOT NULL,
  note text NOT NULL CHECK (char_length(note) BETWEEN 1 AND 300),
  signed_by text NOT NULL,
  signed_name text NOT NULL,
  signed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (log_id, item_key),
  FOREIGN KEY (log_id, item_key) REFERENCES hygiene_items (log_id, item_key),
  FOREIGN KEY (log_id, htx_code) REFERENCES hygiene_logs (id, htx_code)
);

CREATE TABLE scale_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code text NOT NULL,
  equipment_id uuid NOT NULL,
  checked_on date NOT NULL,
  reference_g int NOT NULL CHECK (reference_g BETWEEN 1 AND 1000000),
  reading_g int NOT NULL CHECK (reading_g BETWEEN 0 AND 2000000),
  tolerance_g int NOT NULL,            -- copied from the equipment when written
  within_tolerance boolean NOT NULL,   -- abs(reading_g - reference_g) <= tolerance_g
  action_note text NOT NULL DEFAULT '' CHECK (char_length(action_note) <= 300),
  corrects_id uuid,
  correction_reason text NOT NULL DEFAULT '' CHECK (char_length(correction_reason) <= 300),
  signed_by text NOT NULL,
  signed_name text NOT NULL,
  signed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, htx_code),
  UNIQUE (corrects_id),
  FOREIGN KEY (corrects_id, htx_code) REFERENCES scale_checks (id, htx_code),
  FOREIGN KEY (equipment_id, htx_code) REFERENCES equipment (id, htx_code),
  CHECK (within_tolerance OR action_note <> ''),
  CHECK (corrects_id IS NULL OR correction_reason <> '')
);
CREATE INDEX scale_checks_equipment ON scale_checks (htx_code, equipment_id, checked_on);

CREATE TABLE calibrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code text NOT NULL,
  equipment_id uuid NOT NULL,
  done_on date NOT NULL,
  next_due date NOT NULL CHECK (next_due > done_on),
  method text NOT NULL CHECK (method IN ('kiem_dinh_ngoai', 'noi_bo')),
  provider text NOT NULL DEFAULT '' CHECK (char_length(provider) <= 120),
  certificate_no text NOT NULL DEFAULT '' CHECK (char_length(certificate_no) <= 60),
  stamp_no text NOT NULL DEFAULT '' CHECK (char_length(stamp_no) <= 60),
  result text NOT NULL CHECK (result IN ('dat', 'khong_dat')),
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 300),
  corrects_id uuid,
  correction_reason text NOT NULL DEFAULT '' CHECK (char_length(correction_reason) <= 300),
  signed_by text NOT NULL,
  signed_name text NOT NULL,
  signed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, htx_code),
  UNIQUE (corrects_id),
  FOREIGN KEY (corrects_id, htx_code) REFERENCES calibrations (id, htx_code),
  FOREIGN KEY (equipment_id, htx_code) REFERENCES equipment (id, htx_code),
  CHECK (method <> 'kiem_dinh_ngoai' OR provider <> ''),
  CHECK (corrects_id IS NULL OR correction_reason <> '')
);
CREATE INDEX calibrations_equipment ON calibrations (htx_code, equipment_id, done_on);

CREATE TABLE maintenance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code text NOT NULL,
  equipment_id uuid NOT NULL,
  done_on date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('ve_sinh_sau', 'bao_duong', 'sua_chua')),
  cleaned boolean NOT NULL,
  belts_bearings_ok boolean NOT NULL,
  guards_ok boolean NOT NULL,
  food_grade_lube boolean NOT NULL,
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 300),
  corrects_id uuid,
  correction_reason text NOT NULL DEFAULT '' CHECK (char_length(correction_reason) <= 300),
  signed_by text NOT NULL,
  signed_name text NOT NULL,
  signed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, htx_code),
  UNIQUE (corrects_id),
  FOREIGN KEY (corrects_id, htx_code) REFERENCES maintenance (id, htx_code),
  FOREIGN KEY (equipment_id, htx_code) REFERENCES equipment (id, htx_code),
  CHECK (corrects_id IS NULL OR correction_reason <> '')
);
CREATE INDEX maintenance_equipment ON maintenance (htx_code, equipment_id, done_on);

-- Tasks the approver accepted from the agent. Not a ledger: closing one updates the row.
CREATE TABLE followups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('hieu_chuan', 'bao_duong', 've_sinh')),
  equipment_id uuid,
  due_on date NOT NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  approved_by text NOT NULL,
  approved_role text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  closed_by text,
  closed_name text,
  close_note text NOT NULL DEFAULT '' CHECK (char_length(close_note) <= 300),
  FOREIGN KEY (equipment_id, htx_code) REFERENCES equipment (id, htx_code),
  CHECK (closed_at IS NULL OR close_note <> '')
);
CREATE UNIQUE INDEX followups_open_once ON followups (htx_code, kind, coalesce(equipment_id::text, ''), due_on)
  WHERE closed_at IS NULL;

CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'append-only';
END $$;

CREATE TRIGGER hygiene_logs_append_only BEFORE UPDATE OR DELETE ON hygiene_logs FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER hygiene_items_append_only BEFORE UPDATE OR DELETE ON hygiene_items FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER remediations_append_only BEFORE UPDATE OR DELETE ON remediations FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER scale_checks_append_only BEFORE UPDATE OR DELETE ON scale_checks FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER calibrations_append_only BEFORE UPDATE OR DELETE ON calibrations FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER maintenance_append_only BEFORE UPDATE OR DELETE ON maintenance FOR EACH ROW EXECUTE FUNCTION forbid_change();
