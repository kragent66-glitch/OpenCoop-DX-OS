-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- coop-ledger 0.2.0 (spec 2026-12-02 batch 3, section 8 and 14): documents of other plugins post themselves into the
-- ledger, a void is a reversing posting, the accountant keeps a seasons calendar, and a season settlement is issued
-- with one approval. The ledger stays append-only: nothing here updates or deletes a posting.

-- Four kinds of internal debt. They are neither income nor cost: the code keeps them out of the results, the
-- distribution and the use of services.
ALTER TABLE postings DROP CONSTRAINT postings_kind_check;
ALTER TABLE postings ADD CONSTRAINT postings_kind_check CHECK (kind IN ('SALE', 'PURCHASE', 'SERVICE_FEE', 'INTEREST', 'OTHER_INCOME', 'OTHER_COST',
  'ADVANCE', 'LOAN_DISBURSEMENT', 'LOAN_REPAYMENT', 'SETTLEMENT_OFFSET'));

-- A reversing posting names the one it reverses; a posting is reversed at most once.
ALTER TABLE postings ADD COLUMN reverses_posting_id uuid NULL REFERENCES postings (id);
CREATE UNIQUE INDEX postings_reverses ON postings (reverses_posting_id) WHERE reverses_posting_id IS NOT NULL;

-- The calendar of seasons, kept by the accountant. The days of two seasons of a cooperative never overlap; the store
-- checks that under an advisory lock, so no extension is needed.
CREATE TABLE seasons (
  htx_code   text        NOT NULL,
  code       text        NOT NULL,
  name       text        NOT NULL,
  starts_on  date        NOT NULL,
  ends_on    date        NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, code),
  CHECK (ends_on >= starts_on)
);

-- Events already applied: written in the same transaction as the effect, so a delivery repeated does nothing.
CREATE TABLE received_events (
  htx_code    text        NOT NULL,
  event_id    bigint      NOT NULL,
  topic       text        NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, event_id)
);

-- A document without a member (a ticket or an orchard not yet assigned to a household) cannot be an internal posting.
-- It waits here until the accountant names the member; then it is posted with the same source_ref. The values were
-- read when the event arrived. voided_at is set when the document was voided while it waited.
CREATE TABLE unassigned_documents (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  htx_code    text        NOT NULL,
  source_app  text        NOT NULL,
  source_ref  text        NOT NULL CHECK (source_ref <> ''),
  topic       text        NOT NULL,
  kind        text        NOT NULL,
  amount_vnd  bigint      NOT NULL CHECK (amount_vnd <> 0),
  posted_on   date        NOT NULL,
  season_code text        NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  assigned_at timestamptz NULL,
  voided_at   timestamptz NULL,
  UNIQUE (htx_code, source_app, source_ref)
);

-- The events this plugin sends (settlement.issued): written in the transaction of the settlement, sent afterwards.
-- The same table as dragon-fruit's.
CREATE TABLE pending_events (
  id         uuid        NOT NULL DEFAULT gen_random_uuid(),
  htx_code   text        NOT NULL,
  topic      text        NOT NULL CHECK (topic ~ '^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)?$'),
  subject    text        NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),
  payload    jsonb       NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz,
  event_id   bigint,
  attempts   integer     NOT NULL DEFAULT 0,
  last_error text        NOT NULL DEFAULT '' CHECK (length(last_error) <= 200),
  PRIMARY KEY (htx_code, id),
  UNIQUE (htx_code, topic, subject)
);
CREATE INDEX pending_events_unsent ON pending_events (htx_code, created_at) WHERE sent_at IS NULL;

-- The advance of electricity inside the principal (0 <= advances <= principal), and a flag for a document that changed
-- after the settlement was issued: the accountant handles it with the manual steps.
ALTER TABLE settlements ADD COLUMN advances_vnd bigint NOT NULL DEFAULT 0;
ALTER TABLE settlements ADD CONSTRAINT settlements_advances_check CHECK (advances_vnd >= 0 AND advances_vnd <= principal_vnd);
ALTER TABLE settlements ADD COLUMN changed_after_issue boolean NOT NULL DEFAULT false;
-- The day the loan balance of an AI-issued settlement was read: coop-finance dates its offset repayment at that day.
ALTER TABLE settlements ADD COLUMN basis_as_of date NULL;
