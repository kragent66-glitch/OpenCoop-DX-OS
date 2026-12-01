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

    expect(await service.applySummary(htxCode, first.sessionId, '- Ao A1 cho ăn xong', 8)).toBe(true)
    // Lower summarized_turn does not regress GREATEST(summarized_turn, ...).
    expect(await service.applySummary(htxCode, first.sessionId, '- Ao A1 cho ăn xong', 4)).toBe(true)
    const row = await prisma.$queryRaw<{ summarized_turn: number; turn_count: number }[]>`
      SELECT summarized_turn, turn_count FROM platform.chat_sessions WHERE id = ${first.sessionId}::uuid
    `
    expect(row[0]).toEqual({ summarized_turn: 8, turn_count: 8 })
    expect(await service.listPendingSummaries(htxCode, 5)).toEqual([])
  })
})
