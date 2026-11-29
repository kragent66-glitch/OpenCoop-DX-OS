-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Notifications a plugin sent through the core (spec 4.3): one row per call, the rows are what the limit of 30 an hour
-- for an app and a cooperative counts. Nothing here is ever deleted by the core. Idempotent.
CREATE SCHEMA IF NOT EXISTS platform AUTHORIZATION agrimarket;

CREATE TABLE IF NOT EXISTS platform.app_notifications (
  id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  app_id     text        NOT NULL,
  htx_code   text        NOT NULL,
  title      text        NOT NULL,
  channels   text[]      NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS app_notifications_window ON platform.app_notifications (app_id, htx_code, created_at);
