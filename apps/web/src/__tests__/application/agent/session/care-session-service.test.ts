/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { CARE_IDLE_WAIT_MS, type ChatSession } from '@/domain/agent/chat-session'
import type { ChatSessionRepository } from '@/domain/agent/ports/ChatSessionRepository'
import { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import { ConflictError, NotFoundError, ValidationError } from '@/domain/errors'

const session = { id: 's-1', htxCode: 'TC', status: 'handed_off' } as ChatSession

function service(over: Partial<Record<keyof ChatSessionRepository, jest.Mock>> = {}) {
  const repo = {
    handOff: jest.fn(), release: jest.fn(), closeCareSession: jest.fn(), getCareSession: jest.fn(),
    appendMessage: jest.fn().mockResolvedValue({}), notifyIdleSessions: jest.fn().mockResolvedValue(0), listCareSessions: jest.fn(),
    ...over,
  }
  return { repo, svc: new ChatSessionService(repo as unknown as ChatSessionRepository) }
}

describe('care session transitions', () => {
  it.each([
    ['takeOver', 'handOff', ['TC', 's-1', 'u-9', 'staff_takeover']],
    ['release', 'release', ['TC', 's-1']],
    ['close', 'closeCareSession', ['TC', 's-1']],
  ] as const)('%s returns the session when SQL allows it', async (method, repoMethod, args) => {
    const { repo, svc } = service({ [repoMethod]: jest.fn().mockResolvedValue(session) })
    const call = method === 'takeOver' ? svc.takeOver('TC', 's-1', 'u-9') : svc[method]('TC', 's-1')
    await expect(call).resolves.toBe(session)
    expect(repo[repoMethod]).toHaveBeenCalledWith(...args)
  })

  it('a refused transition is a conflict when the session exists and not found when it does not', async () => {
    const refused = { handOff: jest.fn().mockResolvedValue(null) }
    const exists = service({ ...refused, getCareSession: jest.fn().mockResolvedValue({ session, messages: [] }) })
    await expect(exists.svc.takeOver('TC', 's-1', 'u-9')).rejects.toBeInstanceOf(ConflictError)
    const missing = service({ ...refused, getCareSession: jest.fn().mockResolvedValue(null) })
    await expect(missing.svc.takeOver('TC', 's-1', 'u-9')).rejects.toBeInstanceOf(NotFoundError)
  })

  it('a takeover needs a person: an automatic hand-off is a separate call', async () => {
    const { repo, svc } = service({ handOff: jest.fn().mockResolvedValue(session) })
    await expect(svc.takeOver('TC', 's-1', '  ')).rejects.toBeInstanceOf(ValidationError)
    await svc.handOffAutomatically('TC', 's-1', 'complaint')
    expect(repo.handOff).toHaveBeenCalledWith('TC', 's-1', null, 'complaint')
  })
})

describe('care messages', () => {
  it('a staff reply is trimmed, capped, and only written while the session is handed_off', async () => {
    const { repo, svc } = service()
    await svc.recordStaffTurn('TC', 's-1', `  ${'x'.repeat(3000)}  `)
    expect(repo.appendMessage).toHaveBeenCalledWith(expect.objectContaining({ role: 'staff', requireStatus: 'handed_off', content: 'x'.repeat(2000) }))
    await expect(svc.recordStaffTurn('TC', 's-1', '   ')).rejects.toBeInstanceOf(ValidationError)
  })

  it('an AI care reply is only written while the session is open', async () => {
    const { repo, svc } = service()
    await svc.recordAssistantTurn('TC', 's-1', 'Dạ', null, 'open')
    expect(repo.appendMessage).toHaveBeenCalledWith(expect.objectContaining({ role: 'assistant', requireStatus: 'open' }))
  })
})

describe('idle scan', () => {
  it('asks for sessions waiting at least four hours', async () => {
    const { repo, svc } = service({ notifyIdleSessions: jest.fn().mockResolvedValue(2) })
    const now = new Date('2026-12-02T12:00:00Z')
    await expect(svc.scanIdle('TC', now)).resolves.toBe(2)
    expect(repo.notifyIdleSessions).toHaveBeenCalledWith('TC', new Date(now.getTime() - CARE_IDLE_WAIT_MS))
    expect(CARE_IDLE_WAIT_MS).toBe(4 * 60 * 60 * 1000)
  })
})

describe('listing', () => {
  it('pages with a default of 20 and a cap of 100', async () => {
    const { repo, svc } = service({ listCareSessions: jest.fn().mockResolvedValue({ items: [], total: 0 }) })
    await svc.listCare('TC', { status: 'open' }, { page: 3, pageSize: 500 })
    expect(repo.listCareSessions).toHaveBeenCalledWith('TC', { status: 'open' }, { limit: 100, offset: 200 })
    await svc.listCare('TC', {}, {})
    expect(repo.listCareSessions).toHaveBeenLastCalledWith('TC', {}, { limit: 20, offset: 0 })
  })
})

describe('customer entry and the 7-day hand-off close', () => {
  it('closeStaleHandedOff asks for sessions silent for 7 days', async () => {
    const { repo, svc } = service({ closeStaleHandedOff: jest.fn().mockResolvedValue(3) })
    const now = new Date('2026-12-10T00:00:00Z')
    await expect(svc.closeStaleHandedOff('TC', now)).resolves.toBe(3)
    expect(repo.closeStaleHandedOff).toHaveBeenCalledWith('TC', new Date('2026-12-03T00:00:00Z'))
  })

  it('openCareSession opens the sales workflow; a customer message is stored as user whatever the status', async () => {
    const { repo, svc } = service({ getOrCreateOpen: jest.fn().mockResolvedValue(session) })
    await svc.openCareSession('TC', 'telegram', '42')
    expect(repo.getOrCreateOpen).toHaveBeenCalledWith({ htxCode: 'TC', channel: 'telegram', externalUserId: '42', workflowKind: 'sales' })
    await svc.recordCustomerMessage(session, 'cho hỏi thêm')
    expect(repo.appendMessage).toHaveBeenCalledWith({ htxCode: 'TC', sessionId: 's-1', role: 'user', content: 'cho hỏi thêm' })
  })
})
