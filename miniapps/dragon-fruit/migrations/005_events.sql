-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Part 5 of the dragon-fruit plugin: the events it sends to the core's event box (core.outbox, POST /events), so that
-- coop-finance and coop-ledger can follow the electricity the cooperative advanced and the fruit it bought (spec,
-- sections 1.2 and 6). A row is written in the same transaction as the ticket or the lighting log it is about, then
-- sent; a row the core did not take is sent again by the worker. One row per (topic, subject): a subject is announced once.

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
