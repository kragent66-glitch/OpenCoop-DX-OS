/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import { ConversationService } from '@/application/care/ConversationService'
import { conversationPath } from '@/application/care/conversation-link'
import type { ChatSession, ChatSessionStatus } from '@/domain/agent/chat-session'
import { ConflictError, NotFoundError } from '@/domain/errors'

const U1 = { id: 'u1', role: 'officer' as const }
const U2 = { id: 'u2', role: 'officer' as const }
const MGR = { id: 'm1', role: 'manager' as const }

/** In-memory session row with the rules the writer's SQL enforces under the row lock. */
function setup(status: ChatSessionStatus = 'open', assignedTo: string | null = null) {
  const row = { id: 's1', htxCode: 'TC', channel: 'telegram', externalUserId: '555', workflowKind: 'sales', status, assignedTo, summaryParts: null, summary: '' } as unknown as ChatSession
  const messages: { role: string; content: string }[] = []
  const known = (htx: string, id: string) => htx === 'TC' && id === 's1'
  const mine = (a: { id: string; role: string }) => row.assignedTo === null || row.assignedTo === a.id || a.role === 'manager'
  const actions = {
    takeOver: jest.fn(async (htx: string, id: string, a: { id: string; role: string }) => {
      if (!known(htx, id)) return 'not_found' as const
      if (row.status === 'closed' || (row.status === 'handed_off' && row.assignedTo !== null && (row.assignedTo === a.id || a.role !== 'manager'))) return 'conflict' as const
      Object.assign(row, { status: 'handed_off', assignedTo: a.id })
      return 'ok' as const
    }),
    release: jest.fn(async (htx: string, id: string, a: { id: string; role: string }) => {
      if (!known(htx, id)) return 'not_found' as const
      if (row.status !== 'handed_off') return 'conflict' as const
      if (!mine(a)) return 'not_yours' as const
      Object.assign(row, { status: 'open', assignedTo: null })
      return 'ok' as const
    }),
    close: jest.fn(async (htx: string, id: string, a: { id: string; role: string }) => {
      if (!known(htx, id)) return 'not_found' as const
      if (row.status === 'closed') return 'conflict' as const
      if (!mine(a)) return 'not_yours' as const
      row.status = 'closed'
      return 'ok' as const
    }),
  }
  const staffReplies = {
    sendStaff: jest.fn(async (i: { htxCode: string; sessionId: string; staffId: string; text: string }) => {
      if (!known(i.htxCode, i.sessionId)) return 'not_found' as const
      if (row.status !== 'handed_off') return 'not_handed_off' as const
      if (row.assignedTo !== i.staffId) return 'not_yours' as const
      messages.push({ role: 'staff', content: i.text })
      return 'sent' as const
    }),
  }
  const repo = {
    getCareSession: jest.fn(async (htx: string, id: string) => (known(htx, id) ? { session: row, messages: [] } : null)),
    appendMessage: jest.fn(async (input: { role: string; content: string; requireStatus?: string }) => {
      if (input.requireStatus && row.status !== input.requireStatus) throw new ConflictError('chat_session_status', 'status')
      messages.push({ role: input.role, content: input.content })
    }),
  }
  const sessions = new ChatSessionService(repo as never)
  return { service: new ConversationService({ sessions, staffReplies, actions }), sessions, row, messages, staffReplies, actions, repo }
}

const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string; constructor: { name: string } }) => e.code ?? e.constructor.name)

describe('ConversationService', () => {
  it('a session of another cooperative is not found (404), not leaked', async () => {
    const { service } = setup()
    await expect(service.detail('OTHER', 's1')).rejects.toBeInstanceOf(NotFoundError)
    await expect(service.takeOver('OTHER', 's1', U1)).rejects.toBeInstanceOf(NotFoundError)
    await expect(service.release('OTHER', 's1', MGR)).rejects.toBeInstanceOf(NotFoundError)
    await expect(service.close('OTHER', 's1', MGR)).rejects.toBeInstanceOf(NotFoundError)
    await expect(service.reply('OTHER', 's1', 'u1', 'xin chào')).rejects.toBeInstanceOf(NotFoundError)
  })

  it('two takeovers give one winner and one conflict', async () => {
    const { service, row } = setup()
    const results = await Promise.allSettled([service.takeOver('TC', 's1', U1), service.takeOver('TC', 's1', U2)])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason)).toBeInstanceOf(ConflictError)
    expect(row.assignedTo).toBe('u1')
  })

  it('an officer cannot take a session another person holds; the manager can, as a reassignment', async () => {
    const { service, row } = setup('handed_off', 'u1')
    expect(await code(service.takeOver('TC', 's1', U2))).toBe('care_session_transition')
    expect(row.assignedTo).toBe('u1')
    await service.takeOver('TC', 's1', MGR)
    expect(row.assignedTo).toBe('m1')
  })

  it('an automatic handoff (no assignee) can be taken over by anyone', async () => {
    const { service, row } = setup('handed_off', null)
    await service.takeOver('TC', 's1', U2)
    expect(row.assignedTo).toBe('u2')
  })

  it('the AI stays silent while a person holds the session, and the assignee can write', async () => {
    const { service, sessions, messages } = setup()
    await service.takeOver('TC', 's1', U1)
    await expect(sessions.recordAssistantTurn('TC', 's1', 'Chè giá 100k', null, 'open')).rejects.toBeInstanceOf(ConflictError)
    expect(messages).toEqual([])
    await service.reply('TC', 's1', 'u1', 'Em chào anh')
    expect(messages).toEqual([{ role: 'staff', content: 'Em chào anh' }])
  })

  it('only the assignee can reply: another officer and an unassigned handoff get 409 care_session_not_yours', async () => {
    const held = setup('handed_off', 'u1')
    expect(await code(held.service.reply('TC', 's1', 'u2', 'xin chào'))).toBe('care_session_not_yours')
    expect(await code(held.service.reply('TC', 's1', 'm1', 'xin chào'))).toBe('care_session_not_yours')
    const auto = setup('handed_off', null)
    expect(await code(auto.service.reply('TC', 's1', 'u1', 'xin chào'))).toBe('care_session_not_yours')
    expect(held.messages.concat(auto.messages)).toEqual([])
  })

  it('a staff reply on an open or closed session is a 409 and nothing is queued', async () => {
    for (const status of ['open', 'closed'] as const) {
      const { service, messages } = setup(status)
      expect(await code(service.reply('TC', 's1', 'u1', 'xin chào'))).toBe('care_session_transition')
      expect(messages).toEqual([])
    }
  })

  it('release and close: the assignee or the manager; another officer gets 409 care_session_not_yours', async () => {
    const a = setup('handed_off', 'u1')
    expect(await code(a.service.release('TC', 's1', U2))).toBe('care_session_not_yours')
    expect(await code(a.service.close('TC', 's1', U2))).toBe('care_session_not_yours')
    await a.service.release('TC', 's1', U1)
    expect(a.row.status).toBe('open')
    const b = setup('handed_off', 'u1')
    await b.service.close('TC', 's1', MGR)
    expect(b.row.status).toBe('closed')
    expect(await code(b.service.close('TC', 's1', MGR))).toBe('care_session_transition')
    expect(await code(setup('open').service.release('TC', 's1', U1))).toBe('care_session_transition')
  })

  it('an empty staff reply is refused before anything is written', async () => {
    const { service, staffReplies } = setup('handed_off', 'u1')
    await expect(service.reply('TC', 's1', 'u1', '   ')).rejects.toThrow()
    expect(staffReplies.sendStaff).not.toHaveBeenCalled()
  })

  it('detail returns the four-part summary and the quick replies of the last assistant turn', async () => {
    const { service, row, repo } = setup('handed_off', 'u1')
    row.summaryParts = { chu_de: 'Giá chè', yeu_cau: 'Mua 2 hộp', trang_thai: 'Chờ báo giá', viec_can_lam: 'Gọi lại' }
    repo.getCareSession.mockResolvedValueOnce({
      session: row,
      messages: [
        { id: 1, sessionId: 's1', htxCode: 'TC', turnIndex: 1, role: 'assistant', content: 'a', intent: { intent: 'price', quick_replies: ['Cũ'] }, createdAt: new Date() },
        { id: 2, sessionId: 's1', htxCode: 'TC', turnIndex: 2, role: 'user', content: 'b', intent: null, createdAt: new Date() },
        { id: 3, sessionId: 's1', htxCode: 'TC', turnIndex: 3, role: 'assistant', content: 'c', intent: { intent: 'price', quick_replies: ['Mới 1', 'Mới 2'] }, createdAt: new Date() },
      ],
    } as never)
    const detail = await service.detail('TC', 's1')
    expect(detail.summaryParts).toEqual(row.summaryParts)
    expect(detail.quickReplies).toEqual(['Mới 1', 'Mới 2'])
  })
})

describe('conversationPath', () => {
  it('points a manager and an officer to their own screen', () => {
    expect(conversationPath('manager', 'abc')).toBe('/manager/conversations/abc')
    expect(conversationPath('officer', 'abc')).toBe('/officer/conversations/abc')
  })
})
