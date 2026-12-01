-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- shrimp-farm 0.4.0 (spec 2026-11-30, PR 3: Q4, Q5, Q6): the drug catalogue, the pond event log, disease reports and
-- water advisories per canal. They feed the two gates on ponds.disease_lock and ponds.withdrawal_until.

-- The account of the pond's household, copied when the manager or the officer sets the household (they can read every
-- household of the cooperative). A disease report warns the other households of the canal through these accounts, also
-- when a farmer files it: a farmer's token reads only their own household.
ALTER TABLE ponds ADD COLUMN household_user_id text NULL;

-- The drugs and products the cooperative allows. withdrawal_days is the number of days after the last use during which
-- the shrimp may not be sold; only an approved drug can be written in the log.
CREATE TABLE aquaculture_drugs (
  htx_code          text        NOT NULL,
  code              text        NOT NULL,
  name              text        NOT NULL,
  active_ingredient text        NOT NULL DEFAULT '',
  withdrawal_days   integer     NOT NULL CHECK (withdrawal_days >= 0 AND withdrawal_days <= 365),
  approved          boolean     NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, code)
);

-- The pond log (by day for intensive ponds, by event for QCCT ones). A line is never changed: a mistake is fixed by a
-- new line whose corrects_id names it, once. A DRUG line keeps the withdrawal days of its drug at the time it was
-- written, so a later change to the catalogue does not shorten a withdrawal already running.
-- on_behalf is true when an officer or the manager wrote the line for the pond's household.
CREATE TABLE pond_events (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code         text        NOT NULL,
  pond_code        text        NOT NULL,
  event_on         date        NOT NULL,
  kind             text        NOT NULL CHECK (kind IN ('DRUG', 'LIME', 'PROBIOTIC', 'WATER_IN', 'WATER_OUT', 'OTHER')),
  drug_code        text        NULL,
  withdrawal_days  integer     NULL CHECK (withdrawal_days >= 0),
  dose             text        NOT NULL DEFAULT '',
  note             text        NOT NULL DEFAULT '',
  recorded_by_sub  text        NOT NULL,
  recorded_by_name text        NOT NULL,
  on_behalf        boolean     NOT NULL DEFAULT false,
  corrects_id      uuid        NULL REFERENCES pond_events (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'DRUG') = (drug_code IS NOT NULL)),
  CHECK ((kind = 'DRUG') = (withdrawal_days IS NOT NULL)),
  FOREIGN KEY (htx_code, pond_code) REFERENCES ponds (htx_code, code),
  FOREIGN KEY (htx_code, drug_code) REFERENCES aquaculture_drugs (htx_code, code)
);
CREATE INDEX pond_events_pond ON pond_events (htx_code, pond_code, event_on DESC);
CREATE UNIQUE INDEX pond_events_one_correction ON pond_events (corrects_id) WHERE corrects_id IS NOT NULL;

-- A report of sick shrimp. While a report of a pond is OPEN, the pond has disease_lock and may not let water out.
-- photo_keys are files in the core's file store (scanned like every upload).
CREATE TABLE disease_incidents (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code         text        NOT NULL,
  pond_code        text        NOT NULL,
  reported_on      date        NOT NULL,
  symptoms         text        NOT NULL,
  suspected        text        NOT NULL DEFAULT '',
  vet_reported     boolean     NOT NULL DEFAULT false,
  photo_keys       text[]      NOT NULL DEFAULT '{}',
  status           text        NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  reported_by_sub  text        NOT NULL,
  reported_by_name text        NOT NULL,
  closed_by_name   text        NOT NULL DEFAULT '',
  closed_on        date        NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (htx_code, pond_code) REFERENCES ponds (htx_code, code)
);
CREATE INDEX disease_incidents_open ON disease_incidents (htx_code, pond_code) WHERE status = 'OPEN';

-- An advisory for a canal, often the result of the fisheries office's water monitoring turned into what to do. Saving
-- one sets the canal's water_intake_status.
CREATE TABLE water_advisories (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code        text        NOT NULL,
  canal_code      text        NOT NULL,
  issued_on       date        NOT NULL,
  intake_status   text        NOT NULL CHECK (intake_status IN ('OPEN', 'ADVISORY', 'BLOCKED_DISEASE')),
  source          text        NOT NULL DEFAULT '',
  message         text        NOT NULL,
  created_by_name text        NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (htx_code, canal_code) REFERENCES canal_routes (htx_code, code)
);
CREATE INDEX water_advisories_canal ON water_advisories (htx_code, canal_code, issued_on DESC);
