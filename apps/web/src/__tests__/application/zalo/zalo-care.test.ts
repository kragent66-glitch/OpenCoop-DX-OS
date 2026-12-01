// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ZaloWebhookService, LINK_INSTRUCTIONS } from '@/application/zalo/ZaloWebhookService'
import { FakeZaloInboundRepository } from '../../../../__tests__/__mocks__/zalo-inbound-fakes'

const NOW = new Date('2026-12-02T03:00:00Z')
const text = (msgId: string, body: string, userId = 'z-1') => ({ msgId, zaloUserId: userId, kind: 'text' as const, text: body, imageUrl: null, timestampMs: NOW.getTime() })

function setup(linked = false) {
  const repo = new FakeZaloInboundRepository()
  if (linked) repo.links.push({ zaloUserId: 'z-1', userId: 'kc-1', userName: 'Hoa', role: 'farmer', htxCode: 'ST' } as never)
  const intake = jest.fn(async () => undefined)
  const care = { start: jest.fn(), route: jest.fn(async () => false) }
  const sent: [string, string, string][] = []
  const replies = {
    linkHelp: jest.fn(async () => undefined),
    linkDone: jest.fn(async () => undefined),
    care: jest.fn(async (htx: string, zalo: string, body: string) => { sent.push([htx, zalo, body]) }),
  }
  const service = new ZaloWebhookService(repo, { onText: intake }, () => NOW, replies, care)
  return { service, care, intake, replies, sent }
}

describe('Zalo care entry (behind the same inbound gates)', () => {
  it('"mua <HTX>" from an unlinked sender opens the session and greets on Zalo', async () => {
    const { service, care, replies } = setup()
    care.start.mockResolvedValue({ htxCode: 'TC', text: 'Chào bạn, HTX Thử đây.' })
    const out = await service.handleEvent(text('m1', 'mua tc'))
    expect(out.outcome).toBe('care')
    expect(care.start).toHaveBeenCalledWith('zalo', 'tc', 'z-1')
    expect(replies.care).toHaveBeenCalledWith('TC', 'z-1', 'Chào bạn, HTX Thử đây.')
    expect(replies.linkHelp).not.toHaveBeenCalled()
  })

  it('an unknown or disabled cooperative keeps the link instructions', async () => {
    const { service, care, replies } = setup()
    care.start.mockResolvedValue(null)
    const out = await service.handleEvent(text('m1', 'mua NOPE'))
    expect(out).toEqual({ outcome: 'link_instructions', reply: LINK_INSTRUCTIONS })
    expect(replies.linkHelp).toHaveBeenCalled()
  })

  it('a later message of an unlinked sender with a live session goes to that session', async () => {
    const { service, care, replies } = setup()
    care.route.mockResolvedValue(true)
    const out = await service.handleEvent(text('m2', 'giá chè?'))
    expect(out.outcome).toBe('care')
    expect(care.route).toHaveBeenCalledWith('zalo', 'z-1', 'giá chè?')
    expect(replies.linkHelp).not.toHaveBeenCalled()
  })

  it('an unlinked sender with no session still gets the instructions', async () => {
    const { service } = setup()
    expect((await service.handleEvent(text('m3', 'xin chào'))).outcome).toBe('link_instructions')
  })

  it('a linked member is completely unaffected: the care path is never asked', async () => {
    const { service, care, intake } = setup(true)
    expect((await service.handleEvent(text('m4', 'mua TC'))).outcome).toBe('intake')
    expect(intake).toHaveBeenCalled()
    expect(care.start).not.toHaveBeenCalled()
    expect(care.route).not.toHaveBeenCalled()
  })
})
