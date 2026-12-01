/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import type { ChatSessionRepository } from '@/domain/agent/ports/ChatSessionRepository'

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
        summary: 's'.repeat(900),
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
      updateFlowState: jest.fn(),
      closeOpenSession: jest.fn(),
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
      activeFlow: 'app.shrimp-farm.record_feeding',
      activeStep: 'amount_kg',
      collectedSlots: { pond_id: 'A1' },
    })

    expect(sessionId).toBe('sess-1')
    expect(context.summary).toHaveLength(800)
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
      getOrCreateOpen: jest.fn(),
      appendMessage: jest.fn(),
      recentMessages: jest.fn(),
      updateFlowState: jest.fn(),
      closeOpenSession: jest.fn(),
      listUnsummarized: jest.fn().mockResolvedValue([]),
      saveSummary: jest.fn().mockResolvedValue(true),
    }

    const service = new ChatSessionService(repo)
    await service.listPendingSummaries('ST', 3)
    expect(repo.listUnsummarized).toHaveBeenCalledWith('ST', 8, 3, 20)

    const ok = await service.applySummary('ST', 'sess-1', '  tóm tắt  ', 10)
    expect(ok).toBe(true)
    expect(repo.saveSummary).toHaveBeenCalledWith('ST', 'sess-1', 'tóm tắt', 10)
  })
})
