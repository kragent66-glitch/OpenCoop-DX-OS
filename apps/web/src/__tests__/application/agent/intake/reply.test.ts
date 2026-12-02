/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { DecideProposalUseCase } from '@/application/agent/DecideProposalUseCase'
import { ProposalReplyNotifier } from '@/application/agent/intake/ProposalReplyNotifier'
import { REPLY_TEXT } from '@/application/agent/intake/reply-text'
import { evidenceDigest } from '@/domain/agent/evidence'
import type { Proposal } from '@/domain/agent/proposal'

const base: Proposal = {
  id: '00000000-0000-0000-0000-000000000001', htxCode: 'TC', runId: null, agent: 'assistant', kind: 'notification.internal',
  payload: { template: 'sensor_silent', slots: { parcel_code: 'P-TC-003', sensor: 'soil_moisture', hours: 8 }, subjects: ['sensor_silent:reading-1'] },
  reasonVi: 'x', evidence: { rows: [], sha256: evidenceDigest([]) }, confidence: null, risk: 'low', status: 'proposed', origin: 'user',
  requestedBy: 'u-farmer', requestedByName: 'Hoa', requestedByRole: 'farmer', replyChannel: 'telegram', sourceRef: 'telegram:42:7', dedupeKey: 'k',
  createdAt: new Date('2026-12-01T00:00:00Z'), expiresAt: new Date('2099-12-31T00:00:00Z'), decidedBy: null, decidedByName: null,
  decidedAt: null, decisionChannel: null, decisionNote: null, editedPayload: null, executedAt: null, result: null,
}

describe('REPLY_TEXT', () => {
  it('has the fixed sentence of each outcome', () => {
    expect(REPLY_TEXT.executed('Ghi cho ăn')).toBe('Đã ghi: Ghi cho ăn')
    expect(REPLY_TEXT.rejected('Sai ao')).toBe('Không được duyệt: Sai ao')
    expect(REPLY_TEXT.failed('Ao đã đóng')).toBe('Chưa ghi được: Ao đã đóng')
    expect(REPLY_TEXT.stale('Ao đã thu hoạch')).toBe('Không còn phù hợp: Ao đã thu hoạch')
    expect(REPLY_TEXT.expired()).toBe('Đã hết hạn duyệt')
  })
})

describe('ProposalReplyNotifier', () => {
  const link = { id: 'l', kind: 'user', userId: 'u-farmer', userName: 'Hoa', role: 'farmer', htxCode: 'TC', telegramUserId: '42', chatId: '4242', linkedAt: new Date() }
  const make = (activeLink: unknown) => {
    const links = { activeUserLinkByUser: jest.fn(async () => activeLink), enqueue: jest.fn(async () => undefined) }
    const inApp = jest.fn(async () => undefined)
    return { links, inApp, notifier: new ProposalReplyNotifier({ links: links as never, inApp }) }
  }

  it.each([
    ['executed', 'Ghi cho ăn', 'Đã ghi: Ghi cho ăn'],
    ['rejected', 'Sai ao', 'Không được duyệt: Sai ao'],
    ['failed', 'Ao đã đóng', 'Chưa ghi được: Ao đã đóng'],
    ['stale', 'Ao đã thu hoạch', 'Không còn phù hợp: Ao đã thu hoạch'],
    ['expired', undefined, 'Đã hết hạn duyệt'],
  ] as const)('%s goes to the requester on Telegram', async (outcome, detail, text) => {
    const { links, inApp, notifier } = make(link)
    await notifier.notify(base, outcome, detail)
    expect(links.enqueue).toHaveBeenCalledWith([expect.objectContaining({ htxCode: 'TC', chatId: '4242', op: 'send', text })])
    expect(inApp).not.toHaveBeenCalled()
  })

  it('without an active link the requester gets an in-app notification', async () => {
    const { links, inApp, notifier } = make(null)
    await notifier.notify(base, 'rejected', 'Sai ao')
    expect(links.enqueue).not.toHaveBeenCalled()
    expect(inApp).toHaveBeenCalledWith('u-farmer', 'TC', expect.any(String), 'Không được duyệt: Sai ao')
  })

  it('a link of another cooperative is no link', async () => {
    const { links, inApp, notifier } = make({ ...link, htxCode: 'LB' })
    await notifier.notify(base, 'executed', 'x')
    expect(links.enqueue).not.toHaveBeenCalled()
    expect(inApp).toHaveBeenCalled()
  })

  it('a proposal with no reply channel (MCP, web) is not answered at all', async () => {
    const { links, inApp, notifier } = make(link)
    await notifier.notify({ ...base, replyChannel: null }, 'rejected', 'x')
    expect(links.enqueue).not.toHaveBeenCalled()
    expect(inApp).not.toHaveBeenCalled()
  })

  it('an agent proposal is never answered', async () => {
    const { links, inApp, notifier } = make(link)
    await notifier.notify({ ...base, origin: 'agent' }, 'executed', 'x')
    expect(links.enqueue).not.toHaveBeenCalled()
    expect(inApp).not.toHaveBeenCalled()
  })
})

describe('DecideProposalUseCase replies and the requester', () => {
  const manager = { userId: 'm1', role: 'manager' as const, htxCode: 'TC', htxProfileId: 'h' }
  function run(over: { proposal?: Partial<Proposal>; decision?: 'approve' | 'reject'; channel?: 'web' | 'autopilot'; exec?: jest.Mock; note?: string } = {}) {
    const proposal = { ...base, ...over.proposal }
    const repo = {
      findById: jest.fn(async () => proposal), claim: jest.fn(async () => true), markRejected: jest.fn(async () => true), markStale: jest.fn(),
      markExpired: jest.fn(async () => true), markExecuted: jest.fn(), markFailed: jest.fn(),
    }
    const exec = over.exec ?? jest.fn(async () => ({ done: true }))
    const replies = { notify: jest.fn(async () => undefined) }
    const useCase = new DecideProposalUseCase(repo as never, undefined, exec, undefined, undefined, undefined, replies)
    const outcome = useCase.execute({ proposalId: proposal.id, tenant: manager, userName: 'Quản lý', decision: over.decision ?? 'approve', channel: over.channel ?? 'web', note: over.note })
    return { outcome, exec, replies }
  }

  it('executed: tells the sender and hands the requester to the app', async () => {
    const { outcome, exec, replies } = run()
    expect((await outcome).outcome).toBe('executed')
    expect(exec.mock.calls[0][3]).toEqual({ requestedBy: { sub: 'u-farmer', name: 'Hoa', role: 'farmer', at: '2026-12-01T00:00:00.000Z' }, proposalId: base.id })
    expect(replies.notify).toHaveBeenCalledWith(expect.objectContaining({ id: base.id }), 'executed', 'Thông báo nội bộ')
  })

  it('rejected: sends the manager note', async () => {
    const { outcome, replies } = run({ decision: 'reject', note: 'Sai ao' })
    expect((await outcome).outcome).toBe('rejected')
    expect(replies.notify).toHaveBeenCalledWith(expect.anything(), 'rejected', 'Sai ao')
  })

  it('failed: sends the reason', async () => {
    const { outcome, replies } = run({ exec: jest.fn(async () => { throw new (jest.requireActual('@/domain/errors').ValidationError)('Ao đã đóng') }) })
    expect((await outcome).outcome).toBe('failed')
    expect(replies.notify).toHaveBeenCalledWith(expect.anything(), 'failed', 'Ao đã đóng')
  })

  it('an auto-run says nothing', async () => {
    const { outcome, replies } = run({ channel: 'autopilot' })
    await outcome
    expect(replies.notify).not.toHaveBeenCalled()
  })

  it('a refused decision says nothing', async () => {
    const { outcome, replies } = run({ proposal: { requestedBy: 'm1', risk: 'high' } })
    expect((await outcome).outcome).toBe('self_approval')
    expect(replies.notify).not.toHaveBeenCalled()
  })

  it('a failing notifier never changes the outcome', async () => {
    const { outcome, replies } = run()
    replies.notify.mockRejectedValueOnce(new Error('boom'))
    expect((await outcome).outcome).toBe('executed')
  })

  it('an agent proposal gets no requester context', async () => {
    const { outcome, exec } = run({ proposal: { origin: 'agent', requestedBy: null, requestedByName: null, requestedByRole: null } })
    await outcome
    expect(exec.mock.calls[0][3]).toEqual({ requestedBy: null, proposalId: base.id })
  })
})

describe('ProposalReplyNotifier on Zalo', () => {
  const zaloProposal: Proposal = { ...base, replyChannel: 'zalo', sourceRef: 'zalo:msg-1' }
  const make = (zaloLink: unknown) => {
    const links = { activeUserLinkByUser: jest.fn(async () => null), enqueue: jest.fn(async () => undefined) }
    const zalo = { activeLinkByUser: jest.fn(async () => zaloLink), enqueue: jest.fn(async () => undefined) }
    const inApp = jest.fn(async () => undefined)
    return { links, zalo, inApp, notifier: new ProposalReplyNotifier({ links: links as never, inApp, zalo: zalo as never }) }
  }
  const link = { zaloUserId: 'z-42', userId: 'u-farmer', htxCode: 'TC' }

  it('queues a result row for the active Zalo link and never touches Telegram', async () => {
    const { links, zalo, inApp, notifier } = make(link)
    await notifier.notify(zaloProposal, 'executed', 'Ghi cho ăn')
    expect(zalo.enqueue).toHaveBeenCalledWith([{ htxCode: 'TC', zaloUserId: 'z-42', kind: 'result', text: 'Đã ghi: Ghi cho ăn' }])
    expect(links.enqueue).not.toHaveBeenCalled()
    expect(inApp).not.toHaveBeenCalled()
  })

  it('without a Zalo link the requester gets the in-app notice', async () => {
    const { zalo, inApp, notifier } = make(null)
    await notifier.notify(zaloProposal, 'rejected', 'Sai ao')
    expect(zalo.enqueue).not.toHaveBeenCalled()
    expect(inApp).toHaveBeenCalledWith('u-farmer', 'TC', expect.any(String), 'Không được duyệt: Sai ao')
  })

  it('a Zalo link of another cooperative is no link', async () => {
    const { zalo, inApp, notifier } = make({ ...link, htxCode: 'LB' })
    await notifier.notify(zaloProposal, 'executed', 'x')
    expect(zalo.enqueue).not.toHaveBeenCalled()
    expect(inApp).toHaveBeenCalled()
  })
})
