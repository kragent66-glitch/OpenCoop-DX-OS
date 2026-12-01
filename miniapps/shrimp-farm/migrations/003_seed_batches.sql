-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- shrimp-farm 0.3.0 (spec 2026-11-30, PR 2, Q2): the approved hatcheries, the quarantine certificates and the seed
-- batches. A batch is saved only with a certificate whose file the core's scanner found clean (the Seed Gate).

-- A hatchery the cooperative buys seed from. Only an approved one can be chosen for a new batch.
CREATE TABLE hatcheries (
  htx_code   text        NOT NULL,
  code       text        NOT NULL,
  name       text        NOT NULL,
  address    text        NOT NULL DEFAULT '',
  license_no text        NOT NULL DEFAULT '',
  approved   boolean     NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, code)
);

-- A quarantine certificate: the photo or PDF sits in the core's file store under file_key (apps/shrimp-farm/<htx>/...);
-- the app keeps the key and what is written on the paper. Whether the file is clean is asked of the core each time, not
-- stored here, because the scanner can still quarantine it.
CREATE TABLE quarantine_certs (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code          text        NOT NULL,
  hatchery_code     text        NOT NULL,
  cert_no           text        NOT NULL,
  issued_on         date        NOT NULL,
  file_key          text        NOT NULL,
  filename          text        NOT NULL,
  uploaded_by_sub   text        NOT NULL,
  uploaded_by_name  text        NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (file_key),
  UNIQUE (htx_code, id),
  FOREIGN KEY (htx_code, hatchery_code) REFERENCES hatcheries (htx_code, code)
);
CREATE INDEX quarantine_certs_htx ON quarantine_certs (htx_code, created_at DESC);

-- The foreign keys below carry htx_code, so a batch can never point at a plan or a certificate of another cooperative.
ALTER TABLE crop_plans ADD UNIQUE (htx_code, id);

-- One stocking of seed into a pond. One certificate may cover several batches (one shipment split over ponds).
-- survival_pct is written at the end of the season and scores the hatchery.
CREATE TABLE seed_batches (
  id               uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code         text         NOT NULL,
  pond_code        text         NOT NULL,
  plan_id          uuid         NULL,
  hatchery_code    text         NOT NULL,
  cert_id          uuid         NOT NULL,
  stocked_on       date         NOT NULL,
  post_count       integer      NOT NULL CHECK (post_count > 0),
  seed_size        text         NOT NULL DEFAULT '',
  spf_verified     boolean      NOT NULL DEFAULT false,
  survival_pct     numeric(5,2) NULL CHECK (survival_pct >= 0 AND survival_pct <= 100),
  created_by_sub   text         NOT NULL,
  created_by_name  text         NOT NULL,
  created_at       timestamptz  NOT NULL DEFAULT now(),
  FOREIGN KEY (htx_code, pond_code) REFERENCES ponds (htx_code, code),
  FOREIGN KEY (htx_code, hatchery_code) REFERENCES hatcheries (htx_code, code),
  FOREIGN KEY (htx_code, cert_id) REFERENCES quarantine_certs (htx_code, id),
  FOREIGN KEY (htx_code, plan_id) REFERENCES crop_plans (htx_code, id)
);
CREATE INDEX seed_batches_pond ON seed_batches (htx_code, pond_code, stocked_on DESC);
