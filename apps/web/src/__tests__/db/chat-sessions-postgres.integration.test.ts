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
})
