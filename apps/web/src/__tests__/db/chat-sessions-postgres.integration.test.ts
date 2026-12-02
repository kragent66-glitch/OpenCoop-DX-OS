/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Runs against a throwaway Postgres with init scripts applied, only when LAYOUT_TEST_DATABASE_URL is set.
export {}
const chatDbUrl = process.env.LAYOUT_TEST_DATABASE_URL
const maybeChatSessions = chatDbUrl ? describe : describe.skip

maybeChatSessions('chat sessions on a real Postgres', () => {
  let prisma: import('@prisma/client').PrismaClient
  let repo: import('@/infrastructure/db/agent/PostgresChatSessionRepository').PostgresChatSessionRepository
  let service: import('@/application/agent/session/ChatSessionService').ChatSessionService
  const htxCode = `CS${String(Date.now()).slice(-4)}`

  beforeAll(() => {
    process.env.DATABASE_URL = chatDbUrl
    ;({ prisma } = require('@/infrastructure/db/prisma.client'))
    const { PostgresChatSessionRepository } = require('@/infrastructure/db/agent/PostgresChatSessionRepository')
    const { ChatSessionService } = require('@/application/agent/session/ChatSessionService')
    repo = new PostgresChatSessionRepository()
    service = new ChatSessionService(repo)
  })

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM platform.chat_sessions WHERE htx_code = ${htxCode}`
    await prisma.$disconnect()
  })

  it('persists multi-turn sessions, isolates cooperative scope, lists unsummarized >= 8 turns, and applies rolling summary idempotently', async () => {
    const first = await service.recordUserTurnAndBuildContext({
      htxCode,
      channel: 'zalo',
      externalUserId: 'z-100',
      text: 'Lượt 1: cho ao A1 ăn',
    })
    await service.recordAssistantTurn(htxCode, first.sessionId, 'Loại thức ăn nào ạ?', { type: 'action', name: 'app.shrimp-farm.record_feeding' })

    for (let i = 2; i <= 7; i++) {
      await service.recordUserTurnAndBuildContext({
        htxCode,
        channel: 'zalo',
        externalUserId: 'z-100',
        text: `Tin nhắn ${i}`,
      })
    }

    // 8 turns total: turn_count (8) - summarized_turn (0) >= 8 -> listed once.
    const pending = await service.listPendingSummaries(htxCode, 5)
    expect(pending).toHaveLength(1)
    expect(pending[0].sessionId).toBe(first.sessionId)
    expect(pending[0].fromTurn).toBe(1)
    expect(pending[0].toTurn).toBe(8)
    expect(pending[0].turns).toHaveLength(8)

    // Tenant isolation: another cooperative cannot read or overwrite this session's summary.
    expect(await service.listPendingSummaries('OTHER', 5)).toEqual([])
    expect(await service.applySummary('OTHER', first.sessionId, 'hack', 8)).toBe(false)

    // The slice is leased: an overlapping cycle does not get it again.
    expect(await service.listPendingSummaries(htxCode, 5)).toEqual([])

    expect(await service.applySummary(htxCode, first.sessionId, '- Ao A1 cho ăn xong', 8)).toBe(true)
    // A late or duplicate write with an older or equal turn changes nothing, and neither does one beyond turn_count.
    expect(await service.applySummary(htxCode, first.sessionId, '- bản cũ', 4)).toBe(false)
    expect(await service.applySummary(htxCode, first.sessionId, '- bản trùng', 8)).toBe(false)
    expect(await service.applySummary(htxCode, first.sessionId, '- bản vượt', 99)).toBe(false)
    const row = await prisma.$queryRaw<{ summary: string; summarized_turn: number; turn_count: number }[]>`
      SELECT summary, summarized_turn, turn_count FROM platform.chat_sessions WHERE id = ${first.sessionId}::uuid
    `
    expect(row[0]).toEqual({ summary: '- Ao A1 cho ăn xong', summarized_turn: 8, turn_count: 8 })
    expect(await service.listPendingSummaries(htxCode, 5)).toEqual([])
  })

  it('clears the flow state, closes an idle session, applies retention, and erases a user on unlink while keeping the summary', async () => {
    const t0 = new Date('2026-12-02T10:00:00Z')
    const first = await service.recordUserTurnAndBuildContext({
      htxCode, channel: 'telegram', externalUserId: 't-200', linkedUserId: 'u-200', text: 'cho ao A1 ăn', now: t0,
      activeFlow: 'app.x.y', activeStep: '__card__', collectedSlots: { pond_code: 'A1' },
    })
    await repo.clearFlowState(htxCode, 'telegram', 't-200')
    const cleared = await prisma.$queryRaw<{ active_flow: string | null; collected_slots: unknown }[]>`
      SELECT active_flow, collected_slots FROM platform.chat_sessions WHERE id = ${first.sessionId}::uuid`
    expect(cleared[0]).toEqual({ active_flow: null, collected_slots: {} })

    // Idle for more than 24 hours: the next message opens a new session.
    await prisma.$executeRaw`UPDATE platform.chat_sessions SET last_message_at = now() - interval '30 hours' WHERE id = ${first.sessionId}::uuid`
    const next = await service.recordUserTurnAndBuildContext({ htxCode, channel: 'telegram', externalUserId: 't-200', text: 'hôm nay', now: new Date() })
    expect(next.sessionId).not.toBe(first.sessionId)

    // Retention: a message older than 90 days is deleted, the session and its summary stay.
    await prisma.$executeRaw`UPDATE platform.chat_messages SET created_at = now() - interval '100 days' WHERE session_id = ${first.sessionId}::uuid`
    await prisma.$executeRaw`UPDATE platform.chat_sessions SET summary = 'tóm tắt cũ' WHERE id = ${first.sessionId}::uuid`
    expect(await service.purgeExpired(htxCode, new Date())).toBe(1)
    expect(await service.purgeExpired('OTHER', new Date())).toBe(0)

    // Unlink: the raw messages of the user are erased, the summary and the closed session stay.
    expect(await service.eraseForUser('telegram', { externalUserId: 't-200' })).toBe(1)
    const left = await prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM platform.chat_messages WHERE htx_code = ${htxCode} AND session_id IN (${first.sessionId}::uuid, ${next.sessionId}::uuid)`
    expect(Number(left[0].n)).toBe(0)
    const kept = await prisma.$queryRaw<{ status: string; summary: string }[]>`
      SELECT status, summary FROM platform.chat_sessions WHERE id = ${first.sessionId}::uuid`
    expect(kept[0].summary).toBe('tóm tắt cũ')
  })

  describe('customer care', () => {
    const careHtx = `CC${String(Date.now()).slice(-4)}`
    let care: import('@/infrastructure/db/agent/PostgresCareRequestRepository').PostgresCareRequestRepository
    const events = async (topic: string) =>
      prisma.$queryRaw<{ subject: string | null; payload: Record<string, unknown> }[]>`
        SELECT subject, payload FROM core.outbox WHERE htx_code = ${careHtx} AND topic = ${topic} ORDER BY id`
    const open = (user: string, text = 'giá chè bao nhiêu?') =>
      service.recordUserTurnAndBuildContext({ htxCode: careHtx, channel: 'telegram', externalUserId: user, workflowKind: 'sales', text })

    beforeAll(() => {
      const { PostgresCareRequestRepository } = require('@/infrastructure/db/agent/PostgresCareRequestRepository')
      care = new PostgresCareRequestRepository()
    })
    afterAll(async () => {
      await prisma.$executeRaw`DELETE FROM platform.chat_sessions WHERE htx_code = ${careHtx}`
      await prisma.$executeRaw`DELETE FROM platform.agent_settings WHERE htx_code = ${careHtx}`
    })

    it('a customer message emits an event without text, and a staff or AI message does not', async () => {
      const first = await open('c-1')
      await service.recordAssistantTurn(careHtx, first.sessionId, 'Dạ chè 120.000đ ạ')
      const found = await events('chat.customer.message')
      expect(found).toHaveLength(1)
      expect(found[0].subject).toBe(first.sessionId)
      expect(found[0].payload).toEqual({ session_id: first.sessionId, channel: 'telegram' })
      // An intake message (a farmer's) is not a customer message.
      await service.recordUserTurnAndBuildContext({ htxCode: careHtx, channel: 'telegram', externalUserId: 'f-1', text: 'cho ao A1 ăn' })
      expect(await events('chat.customer.message')).toHaveLength(1)
    })

    it('the idle notice fires once per waiting episode: a reply or a new customer message ends the episode', async () => {
      const first = await open('c-2')
      const setWaiting = (hours: number) =>
        prisma.$executeRaw`UPDATE platform.chat_sessions SET last_customer_at = now() - ${hours}::int * interval '1 hour' WHERE id = ${first.sessionId}::uuid`
      const idle = () => service.scanIdle(careHtx, new Date())

      await setWaiting(3)
      expect(await idle()).toBe(0) // not yet 4 hours
      await setWaiting(5)
      expect(await idle()).toBe(1)
      expect(await idle()).toBe(0) // the same episode: not again
      const idleEvents = (await events('chat.session.idle')).filter((e) => e.subject === first.sessionId)
      expect(idleEvents).toHaveLength(1)
      expect(idleEvents[0].payload).toEqual({ session_id: first.sessionId, channel: 'telegram' })

      // The customer writes again: a new episode, notice allowed once more.
      await open('c-2', 'còn chè không?')
      await setWaiting(5)
      expect(await idle()).toBe(1)
      expect(await idle()).toBe(0)

      // An answer after the customer's message: nothing waits.
      await open('c-2', 'alo?')
      await setWaiting(5)
      await service.recordAssistantTurn(careHtx, first.sessionId, 'Dạ còn ạ')
      expect(await idle()).toBe(0)
      // A closed session is never noticed.
      await open('c-3')
      await prisma.$executeRaw`UPDATE platform.chat_sessions SET last_customer_at = now() - interval '9 hours', status = 'closed' WHERE htx_code = ${careHtx} AND external_user_id = 'c-3'`
      expect(await idle()).toBe(0)
      // Another cooperative's scan never touches these sessions.
      expect(await service.scanIdle('OTHER', new Date())).toBe(0)
    })

    it('takeover, release and close are guarded by the state; staff reply only while handed_off; AI only while open', async () => {
      const first = await open('c-4')
      await expect(service.recordStaffTurn(careHtx, first.sessionId, 'em chào anh')).rejects.toMatchObject({ code: 'chat_session_status' })

      const taken = await service.takeOver(careHtx, first.sessionId, 'user-1')
      expect(taken).toMatchObject({ status: 'handed_off', assignedTo: 'user-1' })
      expect(taken.handedOffAt).toBeInstanceOf(Date)
      await expect(service.takeOver(careHtx, first.sessionId, 'user-2')).rejects.toMatchObject({ code: 'care_session_transition' })
      await expect(service.takeOver('OTHER', first.sessionId, 'user-2')).rejects.toThrow(/Không tìm thấy/)
      const handedOff = (await events('chat.session.handed_off')).filter((e) => e.subject === first.sessionId)
      expect(handedOff).toHaveLength(1)
      expect(handedOff[0].payload).toEqual({ session_id: first.sessionId, assigned_to: 'user-1', reason: 'staff_takeover' })
      expect(taken.handoffReason).toBe('staff_takeover')

      await service.recordStaffTurn(careHtx, first.sessionId, 'Em chào anh, em là nhân viên HTX')
      await expect(service.recordAssistantTurn(careHtx, first.sessionId, 'x', null, 'open')).rejects.toMatchObject({ code: 'chat_session_status' })

      // The customer writes during the handoff: the session stays handed_off and an idle episode starts.
      const detail = await service.getCare(careHtx, first.sessionId)
      expect(detail.messages.map((m) => m.role)).toEqual(['user', 'staff'])

      // A customer who writes during the handoff joins the same session: no second open session next to the one a person holds.
      const joined = await open('c-4', 'tin mới')
      expect(joined.sessionId).toBe(first.sessionId)
      expect((await service.getCare(careHtx, first.sessionId)).session.status).toBe('handed_off')
      expect((await service.getCare(careHtx, first.sessionId)).messages.map((m) => m.content)).toContain('tin mới')
      const released = await service.release(careHtx, first.sessionId)
      expect(released).toMatchObject({ status: 'open', assignedTo: null, handedOffAt: null, handoffReason: null })
      await service.recordAssistantTurn(careHtx, first.sessionId, 'Dạ', null, 'open')
      expect((await service.close(careHtx, first.sessionId)).status).toBe('closed')
      await expect(service.close(careHtx, first.sessionId)).rejects.toMatchObject({ code: 'care_session_transition' })
    })

    it('an automatic hand-off has no assignee and a person can then take it over', async () => {
      const first = await open('c-5')
      expect(await service.handOffAutomatically(careHtx, first.sessionId, 'complaint')).toMatchObject({ status: 'handed_off', assignedTo: null, handoffReason: 'complaint' })
      // A person taking over keeps the automatic reason, in the row and in the event.
      expect(await service.takeOver(careHtx, first.sessionId, 'user-3')).toMatchObject({ assignedTo: 'user-3', handoffReason: 'complaint' })
      const events5 = (await events('chat.session.handed_off')).filter((e) => e.subject === first.sessionId)
      expect(events5.map((e) => (e.payload as { reason: string }).reason)).toEqual(['complaint', 'complaint'])
    })

    it('a customer entering two cooperatives is routed to the one entered last; a handed-off session silent for 7 days closes', async () => {
      const a = await service.openCareSession(careHtx, 'telegram', 'c-9')
      const b = await service.openCareSession('OTHER', 'telegram', 'c-9')
      expect((await service.findLiveCareSession('telegram', 'c-9'))?.id).toBe(b.id)
      expect((await service.openCareSession(careHtx, 'telegram', 'c-9')).id).toBe(a.id)
      expect((await service.findLiveCareSession('telegram', 'c-9'))?.id).toBe(a.id)

      await service.handOffAutomatically(careHtx, a.id, 'timeout')
      expect((await service.openCareSession(careHtx, 'telegram', 'c-9')).id).toBe(a.id) // resumed, not a second open session
      expect(await service.closeStaleHandedOff(careHtx, new Date())).toBe(0)
      await prisma.$executeRaw`UPDATE platform.chat_sessions SET last_message_at = now() - interval '8 days', handed_off_at = now() - interval '8 days' WHERE id = ${a.id}::uuid`
      expect(await service.closeStaleHandedOff('OTHER', new Date())).toBe(0)
      expect(await service.closeStaleHandedOff(careHtx, new Date())).toBe(1)
      expect((await service.getCare(careHtx, a.id)).session.status).toBe('closed')
      await prisma.$executeRaw`DELETE FROM platform.chat_sessions WHERE id = ${b.id}::uuid`
    })

    it('the live-session index refuses a second live care session; a closed session is never resumed; a fresh takeover is not closed as stale', async () => {
      const a = await service.openCareSession(careHtx, 'telegram', 'c-10')
      await expect(
        prisma.$executeRaw`INSERT INTO platform.chat_sessions (htx_code, channel, external_user_id, workflow_kind, status) VALUES (${careHtx}, 'telegram', 'c-10', 'sales', 'handed_off')`
      ).rejects.toThrow()
      await service.handOffAutomatically(careHtx, a.id, 'timeout')
      await expect(
        prisma.$executeRaw`INSERT INTO platform.chat_sessions (htx_code, channel, external_user_id, workflow_kind) VALUES (${careHtx}, 'telegram', 'c-10', 'sales')`
      ).rejects.toThrow() // an open row next to the handed_off one: refused
      // Concurrent first messages end in one session.
      const [x, y] = await Promise.all([service.openCareSession(careHtx, 'telegram', 'c-11'), service.openCareSession(careHtx, 'telegram', 'c-11')])
      expect(x.id).toBe(y.id)

      // A closed session is not live: the next entry opens a new one.
      await service.close(careHtx, a.id)
      const b = await service.openCareSession(careHtx, 'telegram', 'c-10')
      expect(b.id).not.toBe(a.id)
      expect(b.status).toBe('open')

      // An old open session a person takes over now is not stale: the 7 days count from the hand-off.
      await prisma.$executeRaw`UPDATE platform.chat_sessions SET last_message_at = now() - interval '9 days' WHERE id = ${b.id}::uuid`
      await service.takeOver(careHtx, b.id, 'user-7')
      expect(await service.closeStaleHandedOff(careHtx, new Date())).toBe(0)
      expect((await service.getCare(careHtx, b.id)).session.status).toBe('handed_off')
    })

    it('lists customer sessions of the cooperative only, with filters, paging and the last message', async () => {
      const all = await service.listCare(careHtx, {}, { pageSize: 100 })
      expect(all.total).toBeGreaterThanOrEqual(4)
      expect(all.items.every((s) => s.htxCode === careHtx && (s.workflowKind === 'sales' || s.workflowKind === 'cs'))).toBe(true)
      expect(all.items.some((s) => s.externalUserId === 'f-1')).toBe(false) // the intake session is not listed
      const handed = await service.listCare(careHtx, { status: 'handed_off' }, {})
      expect(handed.items.every((s) => s.status === 'handed_off')).toBe(true)
      expect(handed.items[0].lastMessage).not.toBeNull()
      const page = await service.listCare(careHtx, {}, { page: 2, pageSize: 1 })
      expect(page.items).toHaveLength(1)
      expect(page.total).toBe(all.total)
      expect(await service.listCare('OTHER', {}, {})).toEqual({ items: [], total: 0 })
    })

    it('care requests: queue, claim once, finish with the text blanked, expire the old', async () => {
      const first = await open('c-6')
      expect(await care.isCareEnabled(careHtx)).toBe(false)
      await prisma.$executeRaw`INSERT INTO platform.agent_settings (htx_code, agent, enabled) VALUES (${careHtx}, 'customer_care', true)`
      expect(await care.isCareEnabled(careHtx)).toBe(true)

      expect(await care.enqueue({ htxCode: 'OTHER', sessionId: first.sessionId, text: 'x', grounding: {} })).toBeNull()
      const a = await care.enqueue({ htxCode: careHtx, sessionId: first.sessionId, text: 'giá chè?', grounding: { products: [] } })
      const b = await care.enqueue({ htxCode: careHtx, sessionId: first.sessionId, text: 'còn hàng?', grounding: {} })
      expect(a && b).toBeTruthy()

      expect(await care.claim('OTHER', 5, new Date())).toEqual([])
      const claimed = await care.claim(careHtx, 1, new Date())
      expect(claimed).toHaveLength(1)
      expect(claimed[0]).toMatchObject({ id: a, text: 'giá chè?', status: 'claimed', grounding: { products: [] } })
      expect((await care.claim(careHtx, 5, new Date())).map((r) => r.id)).toEqual([b]) // a is not given again

      expect(await care.finish(a as string, 'OTHER', 'done')).toBe(false)
      expect(await care.finish(a as string, careHtx, 'done')).toBe(true)
      expect(await care.finish(a as string, careHtx, 'done')).toBe(false)
      const done = await prisma.$queryRaw<{ status: string; text: string }[]>`SELECT status, text FROM platform.care_requests WHERE id = ${a}::uuid`
      expect(done[0]).toEqual({ status: 'done', text: '' })

      await prisma.$executeRaw`UPDATE platform.care_requests SET created_at = now() - interval '2 minutes' WHERE id = ${b}::uuid`
      const expired = await care.expireOlderThan(new Date(Date.now() - 60_000))
      expect(expired).toContainEqual({ id: b, htxCode: careHtx, sessionId: first.sessionId })
      expect(await care.finish(b as string, careHtx, 'done')).toBe(false)
    })

    it('the attempts cap holds as a backstop: a pending request already claimed 3 times is never claimed again, and requeue never goes below 0', async () => {
      const session = await open('c-7')
      const id = (await care.enqueue({ htxCode: careHtx, sessionId: session.sessionId, text: 'còn hàng?', grounding: {} })) as string
      await prisma.$executeRaw`UPDATE platform.care_requests SET attempts = 3 WHERE id = ${id}::uuid`
      expect((await care.claim(careHtx, 5, new Date())).map((r) => r.id)).not.toContain(id)
      await prisma.$executeRaw`UPDATE platform.care_requests SET status = 'claimed', attempts = 0 WHERE id = ${id}::uuid`
      expect(await care.requeue(id, careHtx)).toBe(true)
      const row = await prisma.$queryRaw<{ attempts: number }[]>`SELECT attempts FROM platform.care_requests WHERE id = ${id}::uuid`
      expect(row[0].attempts).toBe(0)
    })
  })
})
