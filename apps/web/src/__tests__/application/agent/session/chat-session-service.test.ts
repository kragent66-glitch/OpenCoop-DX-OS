/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import type { ChatSessionRepository } from '@/domain/agent/ports/ChatSessionRepository'

// The customer care methods are covered in care-session-service.test.ts.
const careStubs = { listCareSessions: jest.fn(), getCareSession: jest.fn(), handOff: jest.fn(), release: jest.fn(), closeCareSession: jest.fn(), notifyIdleSessions: jest.fn(), findLiveCareSession: jest.fn(), closeStaleHandedOff: jest.fn(), optOutCustomer: jest.fn(), markEntered: jest.fn(), findLastCareSession: jest.fn(), careTaskCandidates: jest.fn() }

describe('ChatSessionService', () => {
  it('caps recent_turns to 6 messages, truncates text & summary, and appends the incoming user turn', async () => {
    const prior = Array.from({ length: 6 }, (_, i) => ({
      id: i + 1,
      sessionId: 'sess-1',
      htxCode: 'ST',
      turnIndex: i + 1,
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: i === 5 ? 'a'.repeat(300) : `msg-${i + 1}`,
      intent: null,
      createdAt: new Date('2026-12-01T00:00:00Z'),
    }))

    const repo: ChatSessionRepository = {
      ...careStubs,
      getOrCreateOpen: jest.fn().mockResolvedValue({
        id: 'sess-1',
        htxCode: 'ST',
        channel: 'telegram',
        externalUserId: '42',
        linkedUserId: 'u-1',
        workflowKind: 'intake',
        status: 'open',
        activeFlow: 'app.shrimp-farm.record_feeding',
        activeStep: 'amount_kg',
        collectedSlots: { pond_id: 'A1' },
        summary: 's'.repeat(1500),
        summarizedTurn: 2,
        turnCount: 8,
        lastMessageAt: new Date('2026-12-01T00:00:00Z'),
        createdAt: new Date('2026-12-01T00:00:00Z'),
        updatedAt: new Date('2026-12-01T00:00:00Z'),
      }),
      appendMessage: jest.fn().mockResolvedValue({
        id: 7,
        sessionId: 'sess-1',
        htxCode: 'ST',
        turnIndex: 9,
        role: 'user',
        content: 'cho ăn 12 kg',
        intent: null,
        createdAt: new Date('2026-12-01T00:01:00Z'),
      }),
      recentMessages: jest.fn().mockResolvedValue(prior),
      clearFlowState: jest.fn(),
      eraseForUser: jest.fn(),
      deleteMessagesOlderThan: jest.fn(),
      closeIdleSession: jest.fn(),
      listUnsummarized: jest.fn(),
      saveSummary: jest.fn(),
    }

    const service = new ChatSessionService(repo)
    const { sessionId, context } = await service.recordUserTurnAndBuildContext({
      htxCode: 'ST',
      channel: 'telegram',
      externalUserId: '42',
      linkedUserId: 'u-1',
      text: 'cho ăn 12 kg',
      now: new Date('2026-12-01T01:00:00Z'),
      activeFlow: 'app.shrimp-farm.record_feeding',
      activeStep: 'amount_kg',
      collectedSlots: { pond_id: 'A1' },
    })

    expect(sessionId).toBe('sess-1')
    expect(context.summary).toHaveLength(1200)
    expect(context.recent_turns).toHaveLength(6)
    expect(context.recent_turns[5].text).toHaveLength(240)
    expect(context.active_flow).toBe('app.shrimp-farm.record_feeding')
    expect(context.active_step).toBe('amount_kg')
    expect(context.collected_slots).toEqual({ pond_id: 'A1' })
    expect(repo.appendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        htxCode: 'ST',
        sessionId: 'sess-1',
        role: 'user',
        content: 'cho ăn 12 kg',
      })
    )
  })

  it('delegates summary listing and trims applied summaries', async () => {
    const repo: ChatSessionRepository = {
      ...careStubs,
      getOrCreateOpen: jest.fn(),
      appendMessage: jest.fn(),
      recentMessages: jest.fn(),
      clearFlowState: jest.fn(),
      eraseForUser: jest.fn(),
      deleteMessagesOlderThan: jest.fn(),
      closeIdleSession: jest.fn(),
      listUnsummarized: jest.fn().mockResolvedValue([]),
      saveSummary: jest.fn().mockResolvedValue(true),
    }

    const service = new ChatSessionService(repo)
    await service.listPendingSummaries('ST', 3)
    expect(repo.listUnsummarized).toHaveBeenCalledWith('ST', 8, 3, 20)

    const ok = await service.applySummary('ST', 'sess-1', '  tóm tắt  ', 10)
    expect(ok).toBe(true)
    expect(repo.saveSummary).toHaveBeenCalledWith('ST', 'sess-1', 'tóm tắt', 10)

    const parts = { chu_de: 'a', yeu_cau: 'b', trang_thai: 'c', viec_can_lam: 'd' }
    await service.applySummary('ST', 'sess-1', 'tóm tắt', 12, parts)
    expect(repo.saveSummary).toHaveBeenLastCalledWith('ST', 'sess-1', 'tóm tắt', 12, parts)
  })

  describe('lifecycle', () => {
    const SESSION = {
      id: 'sess-old',
      htxCode: 'ST',
      channel: 'telegram' as const,
      externalUserId: '42',
      linkedUserId: 'u-1',
      workflowKind: 'intake' as const,
      status: 'open' as const,
      activeFlow: 'app.shrimp-farm.record_feeding',
      activeStep: '__card__',
      collectedSlots: { pond_code: 'A1', amount_kg: 12.5 },
      summary: '',
      summarizedTurn: 0,
      turnCount: 3,
      lastMessageAt: new Date('2026-12-01T08:00:00Z'),
      createdAt: new Date('2026-12-01T08:00:00Z'),
      updatedAt: new Date('2026-12-01T08:00:00Z'),
    }
    const makeRepo = (over: Partial<ChatSessionRepository> = {}): ChatSessionRepository => ({
      ...careStubs,
      getOrCreateOpen: jest.fn().mockResolvedValue(SESSION),
      appendMessage: jest.fn().mockResolvedValue({}),
      recentMessages: jest.fn().mockResolvedValue([]),
      clearFlowState: jest.fn().mockResolvedValue(undefined),
      eraseForUser: jest.fn().mockResolvedValue(0),
      deleteMessagesOlderThan: jest.fn().mockResolvedValue(0),
      closeIdleSession: jest.fn().mockResolvedValue(undefined),
      listUnsummarized: jest.fn(),
      saveSummary: jest.fn(),
      ...over,
    })
    const input = { htxCode: 'ST', channel: 'telegram' as const, externalUserId: '42', text: 'cho ao A2 ăn' }

    it('closes a session idle for more than 24 hours and opens a new one, so yesterday\'s slots never reach today', async () => {
      const fresh = { ...SESSION, id: 'sess-new', activeFlow: null, activeStep: null, collectedSlots: {}, turnCount: 0, lastMessageAt: new Date('2026-12-02T09:00:00Z') }
      const repo = makeRepo({ getOrCreateOpen: jest.fn().mockResolvedValueOnce(SESSION).mockResolvedValueOnce(fresh) })
      const { sessionId, context } = await new ChatSessionService(repo).recordUserTurnAndBuildContext({ ...input, now: new Date('2026-12-02T09:00:00Z') })
      // By id and only while still idle, so a concurrent message that already reopened the user's session is never closed.
      expect(repo.closeIdleSession).toHaveBeenCalledWith('ST', 'sess-old', new Date('2026-12-01T09:00:00Z'))
      expect(sessionId).toBe('sess-new')
      expect(context.active_flow).toBeNull()
      expect(context.collected_slots).toEqual({})
    })

    it('keeps a session that was active within 24 hours', async () => {
      const repo = makeRepo()
      const { sessionId } = await new ChatSessionService(repo).recordUserTurnAndBuildContext({ ...input, now: new Date('2026-12-02T07:59:00Z') })
      expect(repo.closeIdleSession).not.toHaveBeenCalled()
      expect(sessionId).toBe('sess-old')
    })

    it('a fresh sentence passes an empty flow state explicitly (not the stale one of the session)', async () => {
      const repo = makeRepo()
      const { context } = await new ChatSessionService(repo).recordUserTurnAndBuildContext({
        ...input, now: new Date('2026-12-01T09:00:00Z'), activeFlow: null, activeStep: null, collectedSlots: {},
      })
      expect(context).toMatchObject({ active_flow: null, active_step: null, collected_slots: {} })
      expect(repo.appendMessage).toHaveBeenCalledWith(expect.objectContaining({ activeFlow: null, activeStep: null, collectedSlots: {} }))
    })

    it('endFlow clears the flow state of the open session, and a failure never reaches the chat', async () => {
      const repo = makeRepo({ clearFlowState: jest.fn().mockRejectedValue(new Error('db down')) })
      await expect(new ChatSessionService(repo).endFlow('ST', 'zalo', 'z-1')).resolves.toBeUndefined()
      expect(repo.clearFlowState).toHaveBeenCalledWith('ST', 'zalo', 'z-1', 'intake')
    })

    it('purgeExpired deletes this cooperative\'s messages older than 90 days', async () => {
      const repo = makeRepo({ deleteMessagesOlderThan: jest.fn().mockResolvedValue(12) })
      const deleted = await new ChatSessionService(repo).purgeExpired('ST', new Date('2026-12-02T00:00:00Z'))
      expect(deleted).toBe(12)
      expect(repo.deleteMessagesOlderThan).toHaveBeenCalledWith('ST', new Date('2026-09-03T00:00:00Z'))
    })

    it('eraseForUser delegates the unlink erasure', async () => {
      const repo = makeRepo()
      await new ChatSessionService(repo).eraseForUser('telegram', { userId: 'u-1' })
      expect(repo.eraseForUser).toHaveBeenCalledWith('telegram', { userId: 'u-1' })
    })
  })
})
