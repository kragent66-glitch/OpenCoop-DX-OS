/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Runs against a throwaway Postgres with the init scripts and migrations applied, and only when LAYOUT_TEST_DATABASE_URL is set
// (scripts/db-integration.sh sets it). Cooperatives carry a per-run suffix so the rows of other tests do not matter.
export {}
const url = process.env.LAYOUT_TEST_DATABASE_URL
const maybe = url ? describe : describe.skip

maybe('staff tasks on a real Postgres', () => {
  let prisma: import('@prisma/client').PrismaClient
  let sync: import('@/application/agent/staff/StaffSyncUseCase').StaffSyncUseCase
  let tasks: import('@/infrastructure/db/agent/PostgresStaffTaskRepository').PostgresStaffTaskRepository
  let sessions: import('@/infrastructure/db/agent/PostgresChatSessionRepository').PostgresChatSessionRepository
  let syncRepo: import('@/infrastructure/db/agent/PrismaStaffSyncRepository').PrismaStaffSyncRepository
  const HTX = `ST${String(Date.now()).slice(-5)}`
  const insertProposal = async (payload: object, status = 'sent_to_staff_app', expiresInHours = 1, edited: object | null = null) => {
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO platform.agent_proposals (htx_code, agent, kind, payload, reason_vi, evidence, risk, status, dedupe_key, expires_at, decided_by, decided_by_name, decided_at, edited_payload)
      VALUES (${HTX}, 'staff', 'staff.task.create', ${JSON.stringify(payload)}::jsonb, 'x', '{"rows":[],"sha256":"e"}'::jsonb, 'medium', ${status},
        ${`k${Math.random()}`}, now() + ${expiresInHours} * interval '1 hour', 'u1', 'Anh Quản lý', '2026-11-27T01:00:00Z', ${edited ? JSON.stringify(edited) : null}::jsonb)
      RETURNING id::text AS id`
    return rows[0].id
  }

  const rowIdOf = async (proposalId: string) =>
    (await prisma.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM platform.staff_tasks WHERE proposal_id = ${proposalId}::uuid`)[0].id

  beforeAll(() => {
    process.env.DATABASE_URL = url
    ;({ prisma } = require('@/infrastructure/db/prisma.client'))
    const { PrismaStaffSyncRepository } = require('@/infrastructure/db/agent/PrismaStaffSyncRepository')
    const { StaffSyncUseCase } = require('@/application/agent/staff/StaffSyncUseCase')
    syncRepo = new PrismaStaffSyncRepository()
    sync = new StaffSyncUseCase(syncRepo, async () => new Map())
    const { PostgresStaffTaskRepository } = require('@/infrastructure/db/agent/PostgresStaffTaskRepository')
    const { PostgresChatSessionRepository } = require('@/infrastructure/db/agent/PostgresChatSessionRepository')
    tasks = new PostgresStaffTaskRepository()
    sessions = new PostgresChatSessionRepository()
  })
  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM platform.staff_tasks WHERE htx_code = ${HTX}`
    await prisma.$executeRaw`DELETE FROM platform.agent_proposals WHERE htx_code = ${HTX}`
    await prisma.$executeRaw`DELETE FROM platform.chat_sessions WHERE htx_code = ${HTX}`
    await prisma.$executeRaw`DELETE FROM platform.staff_roster WHERE htx_code = ${HTX}`
    await prisma.$disconnect()
  })

  it('GET tasks answers the same JSON for a proposal that was already sent to the staff app', async () => {
    await prisma.$executeRaw`INSERT INTO platform.staff_roster (htx_code, staff_ref, name) VALUES (${HTX}, 'E1', 'Lan')`
    const id = await insertProposal(
      { title_vi: 'Hái chè thửa P-TC-910', due_date: '2026-11-27', assignee_ref: 'E9', source: { kind: 'harvest.approve', proposal_id: 'p-1' } },
      'sent_to_staff_app', 1, { assignee_ref: 'E1', note_vi: 'Mang găng tay' }
    )
    const expired = await insertProposal({ title_vi: 'Hết hạn', due_date: '2026-11-27', assignee_ref: 'E1', source: { kind: 'x' } }, 'sent_to_staff_app', -1)
    await insertProposal({ title_vi: 'Chưa duyệt', due_date: '2026-11-27', assignee_ref: 'E1', source: { kind: 'x' } }, 'proposed')
    await backfill()
    const body = JSON.stringify(await sync.tasks(HTX))
    expect(body).toBe(
      `[{"proposal_id":"${id}","title_vi":"Hái chè thửa P-TC-910","note_vi":"Mang găng tay","parcel_code":null,"due_date":"2026-11-27",` +
        `"assignee_ref":"E1","approved_by_name":"Anh Quản lý","approved_at":"2026-11-27T01:00:00.000Z"}]`
    )
    expect(body).not.toContain(expired)
    // Running the migration again adds nothing.
    await backfill()
    expect((await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM platform.staff_tasks WHERE htx_code = ${HTX}`)[0].n).toBe(1)
  })

  const newTask = (proposalId: string, extra: object = {}) => ({
    htxCode: HTX, proposalId, titleVi: 'Gọi lại khách', noteVi: null, dueDate: '2026-12-05', assigneeKind: 'roster' as const, assigneeRef: 'E1',
    assigneeName: 'Tên trong payload', sourceKind: 'care.handoff', sourceSessionId: null, sourceProposalId: null, ...extra,
  })
  const sessionRow = async (status = 'handed_off') =>
    (await prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO platform.chat_sessions (htx_code, channel, external_user_id, workflow_kind, status, handed_off_at, last_message_at)
      VALUES (${HTX}, 'zalo', ${`z-${Math.random()}`}, 'cs', ${status}, now() - interval '3 days', now() - interval '3 days') RETURNING id::text AS id`)[0].id
  const taskOf = async (proposalId: string) =>
    (await prisma.$queryRaw<{ status: string; closed_reason: string | null; external_ref: string | null; assignee_name: string }[]>`
      SELECT status, closed_reason, external_ref, assignee_name FROM platform.staff_tasks WHERE proposal_id = ${proposalId}::uuid`)[0]

  it('ack moves the row to in_progress with the external ref, and the proposal to executed with an audit event', async () => {
    const id = await insertProposal({ title_vi: 'Ack', due_date: '2026-12-05', assignee_ref: 'E1', source: { kind: 'x' } })
    expect(await tasks.createFromApproval(newTask(id))).toBe('created')
    expect((await taskOf(id)).assignee_name).toBe('Lan') // the roster's name wins over the payload's
    expect(await syncRepo.acknowledge(HTX, id, 'task-77')).toBe('acknowledged')
    expect(await taskOf(id)).toMatchObject({ status: 'in_progress', external_ref: 'task-77' })
    const p = await prisma.$queryRaw<{ status: string; external_ref: string }[]>`SELECT status, external_ref FROM platform.agent_proposals WHERE id = ${id}::uuid`
    expect(p[0]).toEqual({ status: 'executed', external_ref: 'task-77' })
    const audit = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM audit.events WHERE op = 'agent.proposal.executed' AND row_id = ${id}`
    expect(audit[0].n).toBe(1)
    expect(await syncRepo.acknowledge(HTX, id, 'task-77')).toBe('already')
    expect(await syncRepo.acknowledge('OTHER', id, 'task-78')).toBe('not_found')
    expect(JSON.stringify(await sync.tasks(HTX))).not.toContain(id) // no longer pending
  })

  it('closing the chat closes its tasks with source_closed; an ack after that still answers 200 and the row stays done', async () => {
    const session = await sessionRow()
    const id = await insertProposal({ title_vi: 'Đóng', due_date: '2026-12-05', assignee_ref: 'E1', source: { kind: 'care.handoff', session_id: session } })
    expect(await tasks.createFromApproval(newTask(id, { sourceSessionId: session }))).toBe('created')
    expect(await sessions.closeCareSession(HTX, session)).not.toBeNull()
    expect(await taskOf(id)).toMatchObject({ status: 'done', closed_reason: 'source_closed' })
    expect(await syncRepo.acknowledge(HTX, id, 'task-88')).toBe('acknowledged')
    expect(await taskOf(id)).toMatchObject({ status: 'done', closed_reason: 'source_closed', external_ref: null })
    expect(JSON.stringify(await sync.tasks(HTX))).not.toContain(id)
  })

  it('the idle close of handed-off chats closes their tasks too, only in its own cooperative', async () => {
    const session = await sessionRow()
    const id = await insertProposal({ title_vi: 'Hết hạn', due_date: '2026-12-05', assignee_ref: 'E1', source: { kind: 'care.handoff', session_id: session } })
    await tasks.createFromApproval(newTask(id, { sourceSessionId: session }))
    expect(await sessions.closeStaleHandedOff(`${HTX}X`, new Date())).toBe(0)
    expect((await taskOf(id)).status).toBe('open')
    expect(await sessions.closeStaleHandedOff(HTX, new Date())).toBeGreaterThanOrEqual(1)
    expect(await taskOf(id)).toMatchObject({ status: 'done', closed_reason: 'source_closed' })
  })

  it('writes no task for a source session that is already closed (spec 5.5 step 2)', async () => {
    const session = await sessionRow('closed')
    const id = await insertProposal({ title_vi: 'Muộn', due_date: '2026-12-05', assignee_ref: 'E1', source: { kind: 'care.handoff', session_id: session } })
    expect(await tasks.createFromApproval(newTask(id, { sourceSessionId: session }))).toBe('source_closed')
    expect(await taskOf(id)).toBeUndefined()
    expect(await tasks.isSourceSessionHandedOff(HTX, session)).toBe(false)
  })

  it('refuses forbidden transitions in SQL and in the repository, and keeps cooperatives apart', async () => {
    const id = await insertProposal({ title_vi: 'Chuyển', due_date: '2026-12-05', assignee_ref: 'u1', source: { kind: 'x' } })
    await tasks.createFromApproval(newTask(id, { assigneeKind: 'user', assigneeRef: 'u1', assigneeName: 'Cán bộ' }))
    const [row] = await tasks.list(HTX, { assigneeUserId: 'u1', statuses: ['open'] })
    expect(row).toMatchObject({ titleVi: 'Gọi lại khách', assigneeKind: 'user', status: 'open', dueDate: '2026-12-05' })
    expect(await tasks.transition('OTHER', row.id, 'in_progress', 'user:x')).toBeNull()
    expect((await tasks.transition(HTX, row.id, 'in_progress', 'user:u1'))?.status).toBe('in_progress')
    await expect(tasks.transition(HTX, row.id, 'in_progress', 'user:u1')).rejects.toMatchObject({ code: 'STAFF_TASK_TRANSITION' })
    await expect(prisma.$executeRaw`UPDATE platform.staff_tasks SET status = 'open' WHERE id = ${row.id}::uuid`).rejects.toThrow()
    expect((await tasks.reassign(HTX, row.id, { kind: 'roster', ref: 'E1', name: 'Lan' }, 'user:m1'))?.assigneeRef).toBe('E1')
    expect((await tasks.openCountByAssignee(HTX)).get('roster:E1')).toBeGreaterThanOrEqual(1)
    expect((await tasks.transition(HTX, row.id, 'done', 'user:m1'))?.status).toBe('done')
    await expect(tasks.transition(HTX, row.id, 'done', 'user:m1')).rejects.toMatchObject({ code: 'STAFF_TASK_TRANSITION' })
    await expect(tasks.reassign(HTX, row.id, { kind: 'roster', ref: 'E1', name: 'Lan' }, 'user:m1')).rejects.toMatchObject({ code: 'STAFF_TASK_TRANSITION' })
    await expect(prisma.$executeRaw`UPDATE platform.staff_tasks SET status = 'open', closed_reason = NULL WHERE id = ${row.id}::uuid`).rejects.toThrow()
    expect((await tasks.list(HTX, { statuses: ['done'] })).map((t) => t.id)).toContain(row.id)
  })

  it('records one audit event per successful action and none for a refused one; find is per cooperative', async () => {
    const id = await insertProposal({ title_vi: 'Nhật ký', due_date: '2026-12-05', assignee_ref: 'u1', source: { kind: 'x' } })
    await tasks.createFromApproval(newTask(id, { assigneeKind: 'user', assigneeRef: 'u1', assigneeName: 'Cán bộ' }))
    const row = { id: await rowIdOf(id) }
    expect(await tasks.find(HTX, row.id)).toMatchObject({ id: row.id, assigneeRef: 'u1' })
    expect(await tasks.find('OTHER', row.id)).toBeNull()
    await tasks.transition(HTX, row.id, 'in_progress', 'user:u1')
    await expect(tasks.transition(HTX, row.id, 'in_progress', 'user:u1')).rejects.toBeTruthy()
    await tasks.reassign(HTX, row.id, { kind: 'user', ref: 'u2', name: 'Bình' }, 'user:m1')
    await tasks.transition(HTX, row.id, 'done', 'user:u2')
    await expect(tasks.reassign(HTX, row.id, { kind: 'user', ref: 'u3', name: 'x' }, 'user:m1')).rejects.toBeTruthy()
    const events = await prisma.$queryRaw<{ op: string; actor: string }[]>`
      SELECT op, actor FROM audit.events WHERE op LIKE 'staff.task.%' AND row_id = ${row.id} ORDER BY id`
    expect(events).toEqual([
      { op: 'staff.task.started', actor: 'user:u1' },
      { op: 'staff.task.reassigned', actor: 'user:m1' },
      { op: 'staff.task.done', actor: 'user:u2' },
    ])
  })

  it('a roster task given to a web user leaves the staff app list and its ack no longer moves it', async () => {
    await prisma.$executeRaw`INSERT INTO platform.staff_roster (htx_code, staff_ref, name) VALUES (${HTX}, 'E2', 'Mai') ON CONFLICT DO NOTHING`
    const id = await insertProposal({ title_vi: 'Giao lại', due_date: '2026-12-06', assignee_ref: 'E2', source: { kind: 'x' } })
    expect(await tasks.createFromApproval(newTask(id, { assigneeKind: 'roster', assigneeRef: 'E2', assigneeName: 'Mai' }))).toBe('created')
    expect(JSON.stringify(await sync.tasks(HTX))).toContain(id)
    const row = { id: await rowIdOf(id) }
    await tasks.reassign(HTX, row.id, { kind: 'user', ref: 'u5', name: 'Hà' }, 'user:m1')
    expect(JSON.stringify(await sync.tasks(HTX))).not.toContain(id)
    await syncRepo.acknowledge(HTX, id, 'task-88')
    expect(await taskOf(id)).toMatchObject({ status: 'open', external_ref: null })
  })

  it('the owner guard sits in the UPDATE: a row that is not the web user\'s gives 403, never success', async () => {
    const id = await insertProposal({ title_vi: 'Guard', due_date: '2026-12-05', assignee_ref: 'u1', source: { kind: 'x' } })
    await tasks.createFromApproval(newTask(id, { assigneeKind: 'user', assigneeRef: 'u1', assigneeName: 'Cán bộ' }))
    const row = { id: await rowIdOf(id) }
    expect(await tasks.openCountForUser(HTX, 'u1')).toBeGreaterThanOrEqual(1)
    expect(await tasks.openCountForUser(HTX, 'nobody')).toBe(0)
    await tasks.reassign(HTX, row.id, { kind: 'user', ref: 'u2', name: 'Bình' }, 'user:m1') // changed hands after the caller looked
    await expect(tasks.transition(HTX, row.id, 'in_progress', 'user:u1', 'u1')).rejects.toMatchObject({ name: 'ForbiddenError' })
    await expect(tasks.transition(HTX, row.id, 'done', 'user:u1', 'u1')).rejects.toMatchObject({ name: 'ForbiddenError' })
    expect(await tasks.find(HTX, row.id)).toMatchObject({ status: 'open', assigneeRef: 'u2' })
    expect((await tasks.transition(HTX, row.id, 'in_progress', 'user:u2', 'u2'))?.status).toBe('in_progress')
    expect(await tasks.openCountForUser(HTX, 'u2')).toBe(0) // in progress is not open
    await expect(tasks.transition(HTX, row.id, 'in_progress', 'user:u2', 'u2')).rejects.toMatchObject({ code: 'STAFF_TASK_TRANSITION' })
  })

  async function backfill() {
    const fs = require('fs') as typeof import('fs')
    const path = require('path') as typeof import('path')
    const sql = fs.readFileSync(path.join(process.cwd(), 'prisma/migrations/20261202150000_staff_tasks/migration.sql'), 'utf8')
    await prisma.$executeRawUnsafe(sql)
  }

  it('closes the tasks of a chat the staff closes, the customer opts out of, or that goes idle', async () => {
    const { PostgresCareReplyWriter } = require('@/infrastructure/db/care/PostgresCareReplyWriter')
    const make = async (extra: object = {}) => {
      const session = await sessionRow()
      const id = await insertProposal({ title_vi: 'Đóng', due_date: '2026-12-05', assignee_ref: 'E1', source: { kind: 'care.handoff', session_id: session } })
      await tasks.createFromApproval(newTask(id, { sourceSessionId: session, ...extra }))
      return { session, id }
    }
    const staffClosed = await make()
    expect(await new PostgresCareReplyWriter().close(HTX, staffClosed.session, { id: 'u1', role: 'manager', name: 'Q' })).toBe('ok')
    expect(await taskOf(staffClosed.id)).toMatchObject({ status: 'done', closed_reason: 'source_closed' })

    const opted = await make()
    const [{ external_user_id }] = await prisma.$queryRaw<{ external_user_id: string }[]>`SELECT external_user_id FROM platform.chat_sessions WHERE id = ${opted.session}::uuid`
    expect(await sessions.optOutCustomer(HTX, 'zalo', external_user_id)).toBe(1)
    expect(await taskOf(opted.id)).toMatchObject({ status: 'done', closed_reason: 'source_closed' })

    const idle = await make()
    await prisma.$executeRaw`UPDATE platform.chat_sessions SET status = 'open', handed_off_at = NULL WHERE id = ${idle.session}::uuid`
    expect(await sessions.closeIdleSession(HTX, idle.session, new Date())).toBe(true)
    expect(await taskOf(idle.id)).toMatchObject({ status: 'done', closed_reason: 'source_closed' })
  })

  it('does not count roster tasks whose proposal expired, and cuts a long user name to 80 characters', async () => {
    const live = await insertProposal({ title_vi: 'Sống', due_date: '2026-12-05', assignee_ref: 'E1', source: { kind: 'x' } })
    const dead = await insertProposal({ title_vi: 'Chết', due_date: '2026-12-05', assignee_ref: 'E1', source: { kind: 'x' } }, 'sent_to_staff_app', -1)
    const before = (await tasks.openCountByAssignee(HTX)).get('roster:E1') ?? 0
    await tasks.createFromApproval(newTask(live))
    await tasks.createFromApproval(newTask(dead))
    expect((await tasks.openCountByAssignee(HTX)).get('roster:E1')).toBe(before + 1)
    const userTask = await insertProposal({ title_vi: 'Tên dài', due_date: '2026-12-05', assignee_ref: 'u9', source: { kind: 'x' } }, 'executed')
    await tasks.createFromApproval(newTask(userTask, { assigneeKind: 'user', assigneeRef: 'u9', assigneeName: 'N'.repeat(120) }))
    expect((await taskOf(userTask)).assignee_name).toHaveLength(80)
    expect((await tasks.openCountByAssignee(HTX)).get('user:u9')).toBe(1)
  })

  it('careTaskCandidates applies the four conditions, orders complaints first and keeps to its cooperative', async () => {
    const C = `${HTX}C`
    const clean = async () => {
      await prisma.$executeRaw`DELETE FROM platform.staff_tasks WHERE htx_code IN (${C}, ${C + 'X'})`
      await prisma.$executeRaw`DELETE FROM platform.agent_proposals WHERE htx_code = ${C}`
      await prisma.$executeRaw`DELETE FROM platform.chat_sessions WHERE htx_code IN (${C}, ${C + 'X'})`
    }
    await clean()
    const session = async (htx: string, kind: string, status: string, ageHours: number, reason: string | null, parts: object | null = null) =>
      (await prisma.$queryRaw<{ id: string }[]>`
        INSERT INTO platform.chat_sessions (htx_code, channel, external_user_id, workflow_kind, status, handed_off_at, handoff_reason, summary_parts, last_message_at)
        VALUES (${htx}, 'zalo', ${`z-${Math.random()}`}, ${kind}, ${status}, now() - ${ageHours} * interval '1 hour', ${reason}, ${parts ? JSON.stringify(parts) : null}::jsonb, now())
        RETURNING id::text AS id`)[0].id
    const topic = 'Giá chè búp tươi tháng này '.repeat(5)
    const older = await session(C, 'cs', 'handed_off', 5, 'needs_human')
    const legacy = await session(C, 'sales', 'handed_off', 9, null, { chu_de: topic, yeu_cau: 'a', trang_thai: 'b', viec_can_lam: 'c' })
    const complaint = await session(C, 'cs', 'handed_off', 1, 'complaint')
    const withTask = await session(C, 'cs', 'handed_off', 2, 'complaint')
    const proposed = await session(C, 'cs', 'handed_off', 3, 'needs_human')
    const approved = await session(C, 'cs', 'handed_off', 3, 'needs_human')
    const executed = await session(C, 'cs', 'handed_off', 3, 'needs_human')
    await session(C, 'intake', 'handed_off', 4, 'needs_human')
    await session(C, 'cs', 'closed', 4, 'needs_human')
    await session(C + 'X', 'cs', 'handed_off', 4, 'complaint')
    const proposal = async (sessionId: string, status: string) =>
      (await prisma.$queryRaw<{ id: string }[]>`
        INSERT INTO platform.agent_proposals (htx_code, agent, kind, payload, reason_vi, evidence, risk, status, dedupe_key, expires_at, subject_ids)
        VALUES (${C}, 'staff', 'staff.task.create', '{}'::jsonb, 'x', '{"rows":[],"sha256":"e"}'::jsonb, 'medium', ${status}, ${`k${Math.random()}`}, now() + interval '1 hour', ARRAY[${'session:' + sessionId}])
        RETURNING id::text AS id`)[0].id
    await proposal(proposed, 'proposed')
    const expiredSession = await session(C, 'cs', 'handed_off', 3, 'needs_human')
    await proposal(expiredSession, 'proposed')
    await prisma.$executeRaw`UPDATE platform.agent_proposals SET expires_at = now() - interval '1 hour' WHERE subject_ids @> ARRAY[${'session:' + expiredSession}]`
    await proposal(approved, 'approved')
    await proposal(executed, 'executed')
    const taskProposal = await proposal(withTask, 'executed')
    await tasks.createFromApproval(newTask(taskProposal, { htxCode: C, sourceSessionId: withTask, assigneeRef: 'E1' }))
    // A live roster task waits for the staff app with its proposal in sent_to_staff_app.
    await prisma.$executeRaw`UPDATE platform.agent_proposals SET status = 'sent_to_staff_app' WHERE id = ${taskProposal}::uuid`
    await prisma.$executeRaw`UPDATE platform.chat_sessions SET assigned_to = 'kc-1' WHERE id = ${older}::uuid`
    await prisma.$executeRaw`INSERT INTO platform.chat_messages (session_id, htx_code, turn_index, role, content) VALUES (${older}::uuid, ${C}, 1, 'staff', 'xin chào')`
    await prisma.$executeRaw`UPDATE platform.chat_messages SET created_at = now() WHERE session_id = ${older}::uuid`

    // A complaint keeps its own rule: an assigned complaint the staff already answered is still a candidate.
    const answeredComplaint = await session(C, 'cs', 'handed_off', 6, 'complaint')
    await prisma.$executeRaw`UPDATE platform.chat_sessions SET assigned_to = 'kc-2' WHERE id = ${answeredComplaint}::uuid`

    const found = await sessions.careTaskCandidates(C, 20)
    // `older` is assigned and answered by the staff: the SQL leaves it out, as the agent would skip it anyway.
    expect(found.map((f) => f.sessionId)).toEqual([answeredComplaint, complaint, legacy, executed, expiredSession])
    expect(found[0]).toMatchObject({ reason: 'complaint', assignedTo: 'kc-2' })
    expect(found[1]).toMatchObject({ reason: 'complaint', channel: 'zalo', staffReplied: false, assignedTo: null, topicVi: '' })
    expect(found[2].reason).toBeNull()
    expect(found[2].topicVi).toBe(topic.slice(0, 80))
    expect(await sessions.careTaskCandidates(C, 2)).toHaveLength(2)
    await clean()
  })

  it('careTaskCandidates is not starved by chats the agent always skips, and a dead roster task does not block its chat', async () => {
    const C = `${HTX}D`
    const clean = async () => {
      await prisma.$executeRaw`DELETE FROM platform.staff_tasks WHERE htx_code = ${C}`
      await prisma.$executeRaw`DELETE FROM platform.agent_proposals WHERE htx_code = ${C}`
      await prisma.$executeRaw`DELETE FROM platform.chat_sessions WHERE htx_code = ${C}`
    }
    await clean()
    const session = async (reason: string, ageHours: number, assigned: string | null = null) =>
      (await prisma.$queryRaw<{ id: string }[]>`
        INSERT INTO platform.chat_sessions (htx_code, channel, external_user_id, workflow_kind, status, handed_off_at, handoff_reason, assigned_to, last_message_at)
        VALUES (${C}, 'zalo', ${`z-${Math.random()}`}, 'cs', 'handed_off', now() - ${ageHours} * interval '1 hour', ${reason}, ${assigned}, now()) RETURNING id::text AS id`)[0].id
    // 25 older chats the agent skips (assigned, taken over, answered), then the one real candidate.
    for (let i = 0; i < 9; i++) await session('needs_human', 50 + i, 'kc-1')
    for (let i = 0; i < 8; i++) await session('staff_takeover', 40 + i)
    for (let i = 0; i < 8; i++) {
      const id = await session('timeout', 30 + i)
      await prisma.$executeRaw`INSERT INTO platform.chat_messages (session_id, htx_code, turn_index, role, content, created_at) VALUES (${id}::uuid, ${C}, 1, 'staff', 'đã trả lời', now())`
    }
    const real = await session('needs_human', 1)
    expect((await sessions.careTaskCandidates(C, 20)).map((f) => f.sessionId)).toEqual([real])

    // A roster task whose proposal expired and was never acknowledged is dead: it must not block the chat forever.
    const deadProposal = await prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO platform.agent_proposals (htx_code, agent, kind, payload, reason_vi, evidence, risk, status, dedupe_key, expires_at)
      VALUES (${C}, 'staff', 'staff.task.create', '{}'::jsonb, 'x', '{"rows":[],"sha256":"e"}'::jsonb, 'medium', 'sent_to_staff_app', ${`k${Math.random()}`}, now() - interval '1 hour')
      RETURNING id::text AS id`
    await tasks.createFromApproval(newTask(deadProposal[0].id, { htxCode: C, sourceSessionId: real }))
    expect((await sessions.careTaskCandidates(C, 20)).map((f) => f.sessionId)).toEqual([real])
    await prisma.$executeRaw`UPDATE platform.agent_proposals SET expires_at = now() + interval '1 hour' WHERE id = ${deadProposal[0].id}::uuid`
    expect(await sessions.careTaskCandidates(C, 20)).toEqual([])
    await clean()
  })

  it('lists done tasks by finished time, newest first', async () => {
    const C = `${HTX}E`
    await prisma.$executeRaw`DELETE FROM platform.staff_tasks WHERE htx_code = ${C}`
    const row = async (title: string, due: string, doneAgo: string) =>
      prisma.$executeRaw`
        INSERT INTO platform.staff_tasks (htx_code, title_vi, due_date, assignee_kind, assignee_ref, assignee_name, source_kind, status, closed_reason, done_at, updated_at, proposal_id)
        VALUES (${C}, ${title}, ${due}::date, 'user', 'u1', 'U', 'care.handoff', 'done', 'done', now() - ${doneAgo}::interval, now() - ${doneAgo}::interval, gen_random_uuid())`
    await row('xa', '2026-01-01', '5 days')
    await row('moi', '2026-12-30', '1 hour') // later due date but finished long ago would sort wrong by due date
    await row('giua', '2026-06-01', '2 days')
    const list = await tasks.list(C, { statuses: ['done'] })
    expect(list.map((t) => t.titleVi)).toEqual(['moi', 'giua', 'xa'])
    await prisma.$executeRaw`DELETE FROM platform.staff_tasks WHERE htx_code = ${C}`
  })
})
