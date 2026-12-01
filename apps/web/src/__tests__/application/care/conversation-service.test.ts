/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import { ConversationService } from '@/application/care/ConversationService'
import { conversationPath } from '@/application/care/conversation-link'
import type { ChatSession, ChatSessionStatus } from '@/domain/agent/chat-session'
import { ConflictError, NotFoundError } from '@/domain/errors'

/** In-memory session rows with the guards the SQL enforces: handoff from open (or unassigned handed_off), staff writes only while handed_off, AI writes only while open. */
function setup(status: ChatSessionStatus = 'open', assignedTo: string | null = null) {
  const row = { id: 's1', htxCode: 'TC', channel: 'telegram', externalUserId: '555', workflowKind: 'sales', status, assignedTo, summaryParts: null, summary: '' } as unknown as ChatSession
  const messages: { role: string; content: string }[] = []
  const repo = {
    getCareSession: jest.fn(async (htx: string, id: string) => (htx === 'TC' && id === 's1' ? { session: row, messages: messages.map((m, i) => ({ id: i, sessionId: 's1', htxCode: 'TC', turnIndex: i, createdAt: new Date(), intent: null, ...m })) } : null)),
    handOff: jest.fn(async (htx: string, id: string, who: string | null) => {
      if (htx !== 'TC' || id !== 's1') return null
      if (row.status === 'open' || (row.status === 'handed_off' && row.assignedTo === null && who)) {
        row.status = 'handed_off'
        row.assignedTo = who
        return row
      }
      return null
    }),
    release: jest.fn(async () => (row.status === 'handed_off' ? Object.assign(row, { status: 'open', assignedTo: null }) : null)),
    closeCareSession: jest.fn(async () => (row.status !== 'closed' ? Object.assign(row, { status: 'closed' }) : null)),
    appendMessage: jest.fn(async (input: { role: string; content: string; requireStatus?: string }) => {
      if (input.requireStatus && row.status !== input.requireStatus) throw new ConflictError('chat_session_status', 'status')
      messages.push({ role: input.role, content: input.content })
    }),
  }
  const audit = { record: jest.fn(async () => undefined) }
  const staffReplies = {
    sendStaff: jest.fn(async (i: { htxCode: string; sessionId: string; text: string }) => {
      if (i.htxCode !== 'TC' || i.sessionId !== 's1') return 'not_found' as const
      if (row.status !== 'handed_off') return 'not_handed_off' as const
      messages.push({ role: 'staff', content: i.text })
      return 'sent' as const
    }),
  }
  const sessions = new ChatSessionService(repo as never)
  return { service: new ConversationService({ sessions, staffReplies, audit }), sessions, row, messages, audit, staffReplies, repo }
}

describe('ConversationService', () => {
  it('a session of another cooperative is not found (404), not leaked', async () => {
    const { service } = setup()
    await expect(service.detail('OTHER', 's1')).rejects.toBeInstanceOf(NotFoundError)
    await expect(service.takeOver('OTHER', 's1', 'u1')).rejects.toBeInstanceOf(NotFoundError)
    await expect(service.reply('OTHER', 's1', 'u1', 'xin chào')).rejects.toBeInstanceOf(NotFoundError)
  })

  it('two takeovers give one winner and one conflict', async () => {
    const { service, row } = setup()
    const results = await Promise.allSettled([service.takeOver('TC', 's1', 'u1'), service.takeOver('TC', 's1', 'u2')])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect(lost.reason).toBeInstanceOf(ConflictError)
    expect(row.assignedTo).toBe('u1')
  })

  it('the AI stays silent while a person holds the session, and the staff can write', async () => {
    const { service, sessions, messages } = setup()
    await service.takeOver('TC', 's1', 'u1')
    await expect(sessions.recordAssistantTurn('TC', 's1', 'Chè giá 100k', null, 'open')).rejects.toBeInstanceOf(ConflictError)
    expect(messages).toEqual([])
    await service.reply('TC', 's1', 'u1', 'Em chào anh')
    expect(messages).toEqual([{ role: 'staff', content: 'Em chào anh' }])
  })

  it('a staff reply on an open or closed session is a 409 and nothing is queued', async () => {
    for (const status of ['open', 'closed'] as const) {
      const { service, messages } = setup(status)
      await expect(service.reply('TC', 's1', 'u1', 'xin chào')).rejects.toBeInstanceOf(ConflictError)
      expect(messages).toEqual([])
    }
  })

  it('release and close follow the transitions; a repeat is a conflict', async () => {
    const { service } = setup('handed_off', 'u1')
    await service.release('TC', 's1', 'u1')
    await expect(service.release('TC', 's1', 'u1')).rejects.toBeInstanceOf(ConflictError)
    await service.close('TC', 's1', 'u1')
    await expect(service.close('TC', 's1', 'u1')).rejects.toBeInstanceOf(ConflictError)
  })

  it('audits takeover, release and close with the staff user and the session id, and no text', async () => {
    const { service, audit } = setup()
    await service.takeOver('TC', 's1', 'u1')
    await service.reply('TC', 's1', 'u1', 'Số điện thoại của tôi 0912345678')
    await service.release('TC', 's1', 'u1')
    await service.close('TC', 's1', 'u1')
    expect(audit.record.mock.calls).toEqual([
      ['care.session.takeover', 'u1', 's1'],
      ['care.session.release', 'u1', 's1'],
      ['care.session.close', 'u1', 's1'],
    ])
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain('0912345678')
  })

  it('a failed audit does not undo the transition', async () => {
    const { service, audit, row } = setup()
    audit.record.mockRejectedValueOnce(new Error('db'))
    await service.takeOver('TC', 's1', 'u1')
    expect(row.status).toBe('handed_off')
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
