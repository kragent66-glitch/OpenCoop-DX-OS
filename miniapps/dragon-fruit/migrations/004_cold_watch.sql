-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Part 4 of the dragon-fruit plugin: the cooperative's cold rooms (each one an entity cold_room of the core, whose
-- sensors publish over MQTT) and the alerts the orchard-and-cold-watch worker already suggested, so the same alert is
-- not suggested again the same day.

CREATE TABLE cold_rooms (
  htx_code   text             NOT NULL,
  code       text             NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$'),
  name       text             NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  min_temp_c double precision NOT NULL DEFAULT 5,
  max_temp_c double precision NOT NULL DEFAULT 8,
  active     boolean          NOT NULL DEFAULT true,
  created_at timestamptz      NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, code),
  CHECK (min_temp_c < max_temp_c)
);

-- alert_key names what the alert is about (for example cold:KL-01, harvest:CN, puc:BT-HTN-001); one row per key and day.
CREATE TABLE watch_alerts (
  htx_code     text        NOT NULL,
  alert_key    text        NOT NULL CHECK (length(alert_key) BETWEEN 1 AND 120),
  alert_day    date        NOT NULL,
  suggested_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (htx_code, alert_key, alert_day)
);
