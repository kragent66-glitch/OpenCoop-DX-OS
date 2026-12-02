-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Staff tasks (v2.5 Batch 4): why a care chat was handed to a person. It lives in the platform schema
-- (platform/postgres/init/08-agent.sql), outside Prisma's models; the same statements are in that file for new databases.
-- Guarded like the staff sync migration.
DO $$
BEGIN
  IF to_regclass('platform.chat_sessions') IS NOT NULL AND to_regprocedure('audit.capture_row()') IS NOT NULL THEN
    ALTER TABLE platform.chat_sessions ADD COLUMN IF NOT EXISTS handoff_reason text NULL;
    ALTER TABLE platform.chat_sessions DROP CONSTRAINT IF EXISTS chat_sessions_handoff_reason_check;
    ALTER TABLE platform.chat_sessions ADD CONSTRAINT chat_sessions_handoff_reason_check
      CHECK (handoff_reason IS NULL OR handoff_reason IN ('complaint', 'health', 'needs_human', 'timeout', 'guard_refused', 'send_failed', 'staff_takeover'));
  END IF;
END $$;
