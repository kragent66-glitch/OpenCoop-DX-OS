-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Workshop roasting and drying readings, one stream per processing batch. No FK to public.processing_batches
-- (same reason as sensor_readings: outside the Prisma migrations). Rejects go to telemetry.ingest_rejects. Idempotent.
CREATE SCHEMA IF NOT EXISTS telemetry AUTHORIZATION agrimarket;

CREATE TABLE IF NOT EXISTS telemetry.batch_readings (
  htx_code    text             NOT NULL,
  batch_code  text             NOT NULL,
  sensor      text             NOT NULL,
  ts          timestamptz      NOT NULL,
  value       double precision NOT NULL,
  ingested_at timestamptz      NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, batch_code, sensor, ts)
);
