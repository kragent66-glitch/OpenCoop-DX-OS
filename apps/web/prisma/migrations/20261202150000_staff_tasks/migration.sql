-- SPDX-License-Identifier: MIT
-- SPDX-FileCopyrightText: 2026 OpenTea Developers
-- Staff tasks (v2.5 Batch 4): why a care chat was handed to a person, and the staff_tasks table with its transition guard and
-- the backfill of proposals already sent to the staff app. They live in the platform schema (platform/postgres/init/08-agent.sql),
-- outside Prisma's models; the same statements are in that file for new databases. Guarded like the staff sync migration.
DO $$
BEGIN
  IF to_regclass('platform.chat_sessions') IS NOT NULL AND to_regclass('platform.agent_proposals') IS NOT NULL
     AND to_regclass('platform.staff_roster') IS NOT NULL AND to_regprocedure('audit.capture_row()') IS NOT NULL THEN
    ALTER TABLE platform.chat_sessions ADD COLUMN IF NOT EXISTS handoff_reason text NULL;
    ALTER TABLE platform.chat_sessions DROP CONSTRAINT IF EXISTS chat_sessions_handoff_reason_check;
    ALTER TABLE platform.chat_sessions ADD CONSTRAINT chat_sessions_handoff_reason_check
      CHECK (handoff_reason IS NULL OR handoff_reason IN ('complaint', 'health', 'needs_human', 'timeout', 'guard_refused', 'send_failed', 'staff_takeover'));

    CREATE TABLE IF NOT EXISTS platform.staff_tasks (
      id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
      htx_code           text        NOT NULL,
      title_vi           text        NOT NULL CHECK (char_length(title_vi) BETWEEN 1 AND 120),
      note_vi            text        NULL CHECK (note_vi IS NULL OR char_length(note_vi) <= 500),
      due_date           date        NOT NULL,
      assignee_kind      text        NOT NULL CHECK (assignee_kind IN ('user', 'roster')),
      assignee_ref       text        NOT NULL,
      assignee_name      text        NOT NULL CHECK (char_length(assignee_name) BETWEEN 1 AND 80),
      status             text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done')),
      source_kind        text        NOT NULL,
      source_session_id  uuid        NULL,
      source_proposal_id uuid        NULL,
      proposal_id        uuid        NOT NULL UNIQUE,
      external_ref       text        NULL,
      closed_reason      text        NULL CHECK (closed_reason IN ('done', 'source_closed', 'handed_to_staff_app')),
      created_at         timestamptz NOT NULL DEFAULT now(),
      started_at         timestamptz NULL,
      done_at            timestamptz NULL,
      updated_at         timestamptz NOT NULL DEFAULT now(),
      CHECK ((status = 'done') = (closed_reason IS NOT NULL))
    );
    CREATE INDEX IF NOT EXISTS staff_tasks_assignee ON platform.staff_tasks (htx_code, status, assignee_kind, assignee_ref);
    CREATE INDEX IF NOT EXISTS staff_tasks_source_session ON platform.staff_tasks (source_session_id) WHERE status <> 'done';

    -- The only moves: open -> in_progress, and open|in_progress -> done. A done task stays done and keeps its assignee.
    CREATE OR REPLACE FUNCTION platform.staff_tasks_guard() RETURNS trigger
    LANGUAGE plpgsql AS $fn$
    BEGIN
      IF OLD.status = 'done' AND (NEW.status <> 'done' OR NEW.assignee_ref <> OLD.assignee_ref OR NEW.assignee_kind <> OLD.assignee_kind) THEN
        RAISE EXCEPTION 'staff task % is done', OLD.id USING ERRCODE = 'DX409';
      END IF;
      IF OLD.status = 'in_progress' AND NEW.status = 'open' THEN
        RAISE EXCEPTION 'staff task % cannot go back to open', OLD.id USING ERRCODE = 'DX409';
      END IF;
      RETURN NEW;
    END $fn$;
    CREATE OR REPLACE TRIGGER staff_tasks_guard BEFORE UPDATE ON platform.staff_tasks
      FOR EACH ROW EXECUTE FUNCTION platform.staff_tasks_guard();
    CREATE OR REPLACE TRIGGER dxos_audit_row AFTER INSERT OR UPDATE OR DELETE ON platform.staff_tasks
      FOR EACH ROW EXECUTE FUNCTION audit.capture_row();

    -- Staff-app proposals already sent keep reaching the staff app: one open roster task each, identical JSON on the sync route.
    INSERT INTO platform.staff_tasks (htx_code, title_vi, note_vi, due_date, assignee_kind, assignee_ref, assignee_name, status,
                                      source_kind, source_proposal_id, proposal_id, created_at)
    SELECT p.htx_code, m.title_vi, m.note_vi, m.due_date, 'roster', m.assignee_ref,
           left(COALESCE(r.name, m.assignee_ref), 80), 'open', COALESCE(m.source_kind, 'unknown'), m.source_proposal_id, p.id, p.created_at
    FROM platform.agent_proposals p
    CROSS JOIN LATERAL (
      SELECT x->>'title_vi' AS title_vi, x->>'note_vi' AS note_vi, (x->>'due_date')::date AS due_date, x->>'assignee_ref' AS assignee_ref,
             x->'source'->>'kind' AS source_kind,
             CASE WHEN x->'source'->>'proposal_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  THEN (x->'source'->>'proposal_id')::uuid END AS source_proposal_id
      FROM (SELECT p.payload || COALESCE(p.edited_payload, '{}'::jsonb) AS x) merged
    ) m
    LEFT JOIN platform.staff_roster r ON r.htx_code = p.htx_code AND r.staff_ref = m.assignee_ref
    WHERE p.kind = 'staff.task.create' AND p.status = 'sent_to_staff_app' AND p.expires_at > now()
    ON CONFLICT (proposal_id) DO NOTHING;
  END IF;
END $$;
