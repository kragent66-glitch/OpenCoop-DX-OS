-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Event box of the core (v2 phase 2, spec 4.4): core.outbox is written in the same transaction as the business change it
-- announces, through core.emit_event. Append-only like audit.events. Delivery is a later service; this script only produces.
-- The tables live outside Prisma (the web reaches them by raw SQL). Idempotent.
-- Schema core is one of the schemas of schema.prisma: on a database with tables in it and no _prisma_migrations, `prisma
-- migrate deploy` stops with P3005 ("schema is not empty"). So this file does nothing until the first migration ran;
-- platform-init applies it again after `migrate` (docker-entrypoint-initdb.d, which runs it on a fresh database, skips it).
SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS migrated \gset
\if :migrated
CREATE SCHEMA IF NOT EXISTS core;
REVOKE ALL ON SCHEMA core FROM PUBLIC;

CREATE TABLE IF NOT EXISTS core.outbox (
  id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  htx_code    text,                       -- NULL only for a system-wide event
  topic       text        NOT NULL,
  subject     text,
  payload     jsonb       NOT NULL DEFAULT '{}',
  -- The inserting transaction. Ids come from a sequence and commits land out of id order, so a reader may only pass a row
  -- once every transaction below its txid has ended (txid < pg_snapshot_xmin(pg_current_snapshot())); it reads in (txid, id)
  -- order and keeps its position as that pair. No time window can do this: occurred_at is the START of the transaction.
  txid        xid8        NOT NULL DEFAULT pg_current_xact_id()
);
ALTER TABLE core.outbox ADD COLUMN IF NOT EXISTS txid xid8 NOT NULL DEFAULT pg_current_xact_id();

-- The limit of a plugin's events counts its rows of one cooperative in the last hour.
CREATE INDEX IF NOT EXISTS outbox_htx_time ON core.outbox (htx_code, occurred_at);
-- Readers: (txid, id) > cursor ORDER BY txid, id; the agent of a cooperative adds htx_code = ?.
CREATE INDEX IF NOT EXISTS outbox_txid_id ON core.outbox (txid, id);
CREATE INDEX IF NOT EXISTS outbox_htx_txid_id ON core.outbox (htx_code, txid, id);
DROP INDEX IF EXISTS core.outbox_htx_id;  -- the first shape of the agent's read (htx_code, id); nothing uses it now

CREATE TABLE IF NOT EXISTS core.outbox_subscriptions (
  id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          text        NOT NULL UNIQUE,
  topic_pattern text        NOT NULL,     -- a prefix ending in '*', or a full topic
  target_url    text        NOT NULL,
  enabled       boolean     NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- One cursor per consumer: a webhook subscription name, or 'agent:<htx_code>'.
CREATE TABLE IF NOT EXISTS core.outbox_cursors (
  consumer        text        PRIMARY KEY,
  last_id         bigint      NOT NULL DEFAULT 0,
  last_txid       xid8        NOT NULL DEFAULT '0',   -- the position is the pair (last_txid, last_id)
  attempts        int         NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  last_error      text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE core.outbox_cursors ADD COLUMN IF NOT EXISTS last_txid xid8 NOT NULL DEFAULT '0';

-- An event given up on after its attempts ran out; the cursor moves past it.
CREATE TABLE IF NOT EXISTS core.outbox_failures (
  consumer    text        NOT NULL,
  outbox_id   bigint      NOT NULL,
  attempts    int         NOT NULL,
  error_class text        NOT NULL,       -- 'transient' or 'permanent'
  status_code int,
  last_error  text,
  failed_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (consumer, outbox_id)
);

CREATE OR REPLACE FUNCTION core.outbox_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'core.outbox is append-only';
END $$;

CREATE OR REPLACE TRIGGER core_outbox_append_only
  BEFORE UPDATE OR DELETE ON core.outbox
  FOR EACH ROW EXECUTE FUNCTION core.outbox_reject_change();
CREATE OR REPLACE TRIGGER core_outbox_no_truncate
  BEFORE TRUNCATE ON core.outbox
  FOR EACH STATEMENT EXECUTE FUNCTION core.outbox_reject_change();

-- Insert and wake the dispatcher. pg_notify is delivered at commit, so a rolled-back event notifies nobody. Names are
-- schema-qualified: the function must not depend on the search_path of whoever calls it.
CREATE OR REPLACE FUNCTION core.emit_event(p_topic text, p_htx_code text, p_subject text, p_payload jsonb)
RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE
  v_id bigint;
BEGIN
  IF p_topic IS NULL OR p_topic !~ '^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*){1,3}$' THEN
    RAISE EXCEPTION 'invalid event topic: %', coalesce(p_topic, '<null>') USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF octet_length(coalesce(p_payload, '{}'::jsonb)::text) > 4096 THEN
    RAISE EXCEPTION 'event payload is larger than 4096 bytes' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO core.outbox (htx_code, topic, subject, payload)
  VALUES (p_htx_code, p_topic, p_subject, coalesce(p_payload, '{}'::jsonb))
  RETURNING id INTO v_id;
  PERFORM pg_notify('core_outbox', v_id::text);
  RETURN v_id;
END $$;
-- Only the owner role calls them (the web connects as it); no other role gets to write an event or run the trigger function.
REVOKE EXECUTE ON FUNCTION core.emit_event(text, text, text, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION core.outbox_reject_change() FROM PUBLIC;
\endif
