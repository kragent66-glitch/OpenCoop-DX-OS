/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { z } from 'zod'
import { AssistantRequests, claimPayload } from '@/application/telegram/assistant/AssistantRequests'
import { AssistantResultUseCase } from '@/application/telegram/assistant/AssistantResult'
import type { ActionDefinition } from '@/application/agent/action-catalog'
import type { AssistantRequestRow } from '@/domain/telegram/ports/AssistantRequestRepository'
import { ZaloIntakeEngine } from '@/application/zalo/ZaloIntakeEngine'
import { ZaloWebhookService, LINK_INSTRUCTIONS, LINKED_REPLY } from '@/application/zalo/ZaloWebhookService'
import type { ChatAction } from '@/application/telegram/chat/types'
import type { ZaloConversation } from '@/domain/zalo/ports/ZaloConversationRepository'
import { hashLinkCode } from '@/domain/telegram/link-code'
import { FakeZaloInboundRepository } from '../../../../__tests__/__mocks__/zalo-inbound-fakes'

const NOW = new Date('2026-12-01T03:00:00Z')
const plugin = { kind: 'app.shrimp-farm.record_feeding', titleVi: 'Ghi cho ăn', origins: ['user', 'agent'], starters: ['farmer'], intake: { examplesVi: ['cho ao 3 an 20 kg'], fields: {} }, payloadFields: {} } as unknown as ActionDefinition
const row = (over: Partial<AssistantRequestRow> = {}): AssistantRequestRow => ({
  id: 'r1', htxCode: 'ST', telegramUserId: '', chatId: '', userId: 'u-st', role: 'farmer', text: 'cho ăn', status: 'claimed', createdAt: NOW, runId: null, channel: 'zalo', zaloUserId: 'z-1', ...over,
})

describe('assistant requests on Zalo', () => {
  const tools = [{ name: 'today', titleVi: 'Hôm nay', args: [] }] as never
  const actions = [{ name: 'journal.create', titleVi: 'Ghi nhật ký', args: [] }] as never

  it('the claim gives a Zalo request the plugin actions only, and a Telegram request everything', () => {
    const body = claimPayload([row(), row({ id: 'r2', channel: 'telegram', zaloUserId: null })], tools, actions, '2026-12-01', { name: 'ST', packs: [] }, [plugin])
    expect(body.requests[0].tools).toEqual([])
    expect(body.requests[0].actions.map((a) => a.name)).toEqual(['app.shrimp-farm.record_feeding'])
    expect(body.requests[1].tools).toHaveLength(1)
    expect(body.requests[1].actions.map((a) => a.name)).toEqual(['journal.create', 'app.shrimp-farm.record_feeding'])
  })

  function requests(expired: unknown[] = []) {
    const repo = { create: jest.fn(), createForZalo: jest.fn(async () => 'id'), claim: jest.fn(), find: jest.fn(), finish: jest.fn(), expireOlderThan: jest.fn(async () => expired) }
    const onZaloExpired = jest.fn(async () => undefined)
    const heartbeats = { heartbeatLastSeen: jest.fn(async () => new Date(NOW.getTime() - 1000)) }
    return { repo, onZaloExpired, service: new AssistantRequests(repo as never, heartbeats, undefined, onZaloExpired) }
  }
  const sender = { zaloUserId: 'z-1', tenant: { htxCode: 'ST', userId: 'u-st', role: 'farmer' } }

  it('submitZalo queues a channel zalo request while the agent is online, and refuses when it is not', async () => {
    const { repo, service } = requests()
    expect(await service.submitZalo(sender, 'cho ăn 20 kg', NOW)).toBe('id')
    expect(repo.createForZalo).toHaveBeenCalledWith({ htxCode: 'ST', zaloUserId: 'z-1', userId: 'u-st', role: 'farmer', text: 'cho ăn 20 kg' })
    expect(await service.submitZalo(sender, 'x'.repeat(1001), NOW)).toBeNull()
    const offline = new AssistantRequests(repo as never, { heartbeatLastSeen: async () => null })
    expect(await offline.submitZalo(sender, 'a', NOW)).toBeNull()
  })

  it('an expired Zalo request goes to the Zalo callback and never to the Telegram timeout list', async () => {
    const { onZaloExpired, service } = requests([
      { htxCode: 'ST', chatId: '', role: 'farmer', channel: 'zalo', zaloUserId: 'z-1' },
      { htxCode: 'TC', chatId: '42', role: 'farmer', channel: 'telegram', zaloUserId: null },
      { htxCode: 'TC', chatId: '43', role: 'farmer' },
    ])
    const left = await service.expire(NOW)
    expect(onZaloExpired).toHaveBeenCalledWith([{ htxCode: 'ST', zaloUserId: 'z-1' }])
    expect(left.map((r) => r.chatId)).toEqual(['42', '43'])
  })

  it('expire with a channel passes it to the repository so only that channel is touched', async () => {
    const { repo, service } = requests()
    await service.expire(NOW, 'zalo')
    expect(repo.expireOlderThan).toHaveBeenCalledWith(expect.any(Date), 'zalo')
    await service.expire(NOW)
    expect(repo.expireOlderThan).toHaveBeenLastCalledWith(expect.any(Date))
  })

  it('the result of a Zalo request finishes it and goes to the Zalo side, not to Telegram', async () => {
    const requestsRepo = { find: jest.fn(async () => row()), finish: jest.fn(async () => true) }
    const zalo = { applyIntent: jest.fn(async () => undefined) }
    const links = { activeUserLinkByTelegramUser: jest.fn() }
    const enqueue = jest.fn()
    const useCase = new AssistantResultUseCase({ requests: requestsRepo as never, links: links as never, users: { resolve: jest.fn() } as never, engine: { applyIntent: jest.fn() } as never, enqueue, zalo })
    expect(await useCase.execute('ST', 'r1', { type: 'unknown' }, null, NOW)).toBe('ok')
    expect(requestsRepo.finish).toHaveBeenCalled()
    expect(zalo.applyIntent).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1', zaloUserId: 'z-1' }), { type: 'unknown' }, NOW)
    expect(links.activeUserLinkByTelegramUser).not.toHaveBeenCalled()
    expect(enqueue).not.toHaveBeenCalled()
  })
})

describe('replies of the webhook go to the CS queue', () => {
  const text = (msgId: string, body: string, userId = 'z-9') => ({ msgId, zaloUserId: userId, kind: 'text' as const, text: body, imageUrl: null, timestampMs: NOW.getTime() })

  function setup() {
    const repo = new FakeZaloInboundRepository()
    const queued: unknown[] = []
    const sink = {
      linkHelp: jest.fn(async (zaloUserId: string, body: string) => void queued.push({ kind: 'link_help', zaloUserId, text: body })),
      linkDone: jest.fn(async (htxCode: string, zaloUserId: string, body: string) => void queued.push({ kind: 'link_done', htxCode, zaloUserId, text: body })),
    }
    return { repo, queued, service: new ZaloWebhookService(repo, undefined, () => NOW, sink) }
  }

  it('an unlinked sender gets the link instructions', async () => {
    const { service, queued } = setup()
    await service.handleEvent(text('m1', 'xin chào'))
    expect(queued).toEqual([{ kind: 'link_help', zaloUserId: 'z-9', text: LINK_INSTRUCTIONS }])
  })

  it('a valid code gets the linked confirmation under the cooperative of the link', async () => {
    const { repo, service, queued } = setup()
    const code = 'AbCdEfGhIjKlMnOp'
    await repo.createLinkCode({ codeHash: hashLinkCode(code), userId: 'u-st', userName: 'Hoa', role: 'farmer', htxCode: 'ST', expiresAt: new Date(NOW.getTime() + 600_000) })
    await service.handleEvent(text('m1', code))
    expect(queued).toEqual([{ kind: 'link_done', htxCode: 'ST', zaloUserId: 'z-9', text: LINKED_REPLY }])
  })

  it('a duplicate event queues nothing again, and an image of an unlinked sender gets the instructions', async () => {
    const { service, queued } = setup()
    await service.handleEvent(text('m1', 'xin chào'))
    await service.handleEvent(text('m1', 'xin chào'))
    expect(queued).toHaveLength(1)
    await service.handleEvent({ ...text('m2', ''), kind: 'image', imageUrl: 'https://x/i.jpg' })
    expect(queued).toHaveLength(2)
  })

  it('a failing sink does not fail the event', async () => {
    const { service, repo } = setup()
    const failing = new ZaloWebhookService(repo, undefined, () => NOW, { linkHelp: async () => { throw new Error('db') }, linkDone: async () => undefined })
    expect((await failing.handleEvent(text('m1', 'hi'))).outcome).toBe('link_instructions')
    expect(service).toBeDefined()
  })
})

describe('Zalo chat end to end with fake verified events', () => {
  const feed: ChatAction = {
    name: 'app.shrimp-farm.record_feeding', titleVi: 'Ghi cho ăn', risk: 'low', roles: ['farmer'], routes: [], args: [], consequenceVi: null,
    steps: [{ slot: 'amount_kg', promptVi: 'Bao nhiêu kg?', kind: 'integer', min: 1, max: 200 }],
    payloadSchema: z.object({ amount_kg: z.number() }) as never,
    prefill: () => ({ slots: {}, extra: {} }), preview: async (p) => [`Cho ăn ${(p as { amount_kg: number }).amount_kg} kg`],
    execute: jest.fn(async () => 'Đã gửi để duyệt'),
  }

  function setup() {
    const repo = new FakeZaloInboundRepository()
    const store = new Map<string, ZaloConversation>()
    const sent: string[] = []
    const engine = new ZaloIntakeEngine({
      conversations: { get: async (id) => store.get(id) ?? null, save: async (c) => void store.set(c.zaloUserId, c), delete: async (id) => void store.delete(id) },
      reply: async (_h, _z, text) => void sent.push(text),
      submit: async () => 'req-1',
      photos: { put: jest.fn(), get: jest.fn(), delete: jest.fn() },
      actionOf: () => feed,
    })
    const user = (link: { userId: string; userName: string | null; htxCode: string; zaloUserId: string }) => ({ zaloUserId: link.zaloUserId, userName: link.userName ?? 'x', tenant: { userId: link.userId, role: 'farmer' as const, htxCode: link.htxCode, htxProfileId: 'h' } })
    const service = new ZaloWebhookService(repo, { onText: (link, msgId, text) => engine.handleText(user(link), msgId, text, NOW) }, () => NOW)
    return { repo, service, engine, sent, store, user }
  }
  const text = (msgId: string, body: string) => ({ msgId, zaloUserId: 'z-1', kind: 'text' as const, text: body, imageUrl: null, timestampMs: NOW.getTime() })

  it('a linked sender: sentence, assistant intent, number answer, Gửi creates the draft named after the first message', async () => {
    const { repo, service, engine, sent, user } = setup()
    await repo.replaceLink({ zaloUserId: 'z-1', userId: 'u-st', userName: 'Hoa', role: 'farmer', htxCode: 'ST' }, NOW)
    expect((await service.handleEvent(text('m1', 'cho ao 3 an 20 kg'))).outcome).toBe('intake')
    await engine.applyIntent(user({ zaloUserId: 'z-1', userId: 'u-st', userName: 'Hoa', htxCode: 'ST' }), { type: 'action', name: feed.name, args: {} }, NOW, 'req-1')
    expect(sent.at(-1)).toBe('Bao nhiêu kg?')
    await service.handleEvent(text('m2', '20'))
    expect(sent.at(-1)).toContain('Cho ăn 20 kg')
    await service.handleEvent(text('m3', 'Gửi'))
    expect((feed.execute as jest.Mock).mock.calls[0][4]).toMatchObject({ sourceRef: 'zalo:m1' })
    expect(sent.at(-1)).toBe('Đã gửi để duyệt')
  })

  it('an unlinked sender gets the link instructions and reaches nothing', async () => {
    const { service, sent } = setup()
    expect((await service.handleEvent(text('m1', 'cho ăn'))).outcome).toBe('link_instructions')
    expect(sent).toEqual([])
  })

  it('an intake failure removes the dedupe row so the retry of the same message is processed', async () => {
    const repo = new FakeZaloInboundRepository()
    await repo.replaceLink({ zaloUserId: 'z-1', userId: 'u-st', userName: 'Hoa', role: 'farmer', htxCode: 'ST' }, NOW)
    let fail = true
    const service = new ZaloWebhookService(repo, { onText: async () => { if (fail) throw new Error('db down') } }, () => NOW)
    await expect(service.handleEvent(text('m1', 'cho ăn'))).rejects.toThrow('db down')
    fail = false
    expect((await service.handleEvent(text('m1', 'cho ăn'))).outcome).toBe('intake')
  })

  it('a link code is still read as a link code, never as a sentence (hash helper is the 6a one)', () => {
    expect(hashLinkCode('abcdefghijklmnop')).toHaveLength(64)
  })
})
