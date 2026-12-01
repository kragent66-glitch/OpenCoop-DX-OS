// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ZaloLinkService } from '@/application/zalo/ZaloLinkService'
import { ZaloWebhookService, LINK_INSTRUCTIONS, type ZaloIntake } from '@/application/zalo/ZaloWebhookService'
import { hashLinkCode } from '@/domain/telegram/link-code'
import { FakeZaloInboundRepository, RETENTION_MS } from '../../../../__tests__/__mocks__/zalo-inbound-fakes'

const NOW = new Date('2026-12-01T03:00:00Z')
const actor = { userId: 'kc-1', userName: 'Lê Thị Hoa', role: 'farmer', htxCode: 'ST' }

function setup() {
  const repo = new FakeZaloInboundRepository()
  const intake: ZaloIntake & { texts: string[][] } = { texts: [], onText: async (link, _msgId, text) => { intake.texts.push([link.userId, text]) } }
  let now = NOW
  const service = new ZaloWebhookService(repo, intake, () => now)
  const links = new ZaloLinkService(repo, () => now)
  return { repo, intake, service, links, setNow: (d: Date) => { now = d } }
}
const text = (msgId: string, body: string, userId = 'z-1', at = NOW) => ({ msgId, zaloUserId: userId, kind: 'text' as const, text: body, imageUrl: null, timestampMs: at.getTime() })

describe('ZaloWebhookService.handleEvent', () => {
  it('turns the same msg_id into one row and says duplicate the second time', async () => {
    const { repo, service } = setup()
    expect((await service.handleEvent(text('m1', 'xin chào'))).outcome).toBe('link_instructions')
    expect((await service.handleEvent(text('m1', 'xin chào'))).outcome).toBe('duplicate')
    expect(repo.inbound).toHaveLength(1)
  })

  it('refuses a timestamp 301 s old or ahead, accepts 299 s, and writes nothing for the refused', async () => {
    const { repo, service } = setup()
    expect((await service.handleEvent(text('old', 'a', 'z-1', new Date(NOW.getTime() - 301_000)))).outcome).toBe('stale_timestamp')
    expect((await service.handleEvent(text('new', 'a', 'z-1', new Date(NOW.getTime() + 301_000)))).outcome).toBe('stale_timestamp')
    expect(repo.inbound).toHaveLength(0)
    expect((await service.handleEvent(text('ok', 'a', 'z-1', new Date(NOW.getTime() - 299_000)))).outcome).not.toBe('stale_timestamp')
  })

  it('deletes rows older than 7 days when a new one is inserted', async () => {
    const { repo, service, setNow } = setup()
    await service.handleEvent(text('eight-days', 'a'))
    setNow(new Date(NOW.getTime() + 8 * 24 * 3600 * 1000))
    const later = new Date(NOW.getTime() + 8 * 24 * 3600 * 1000)
    await service.handleEvent(text('fresh', 'b', 'z-1', later))
    expect(repo.inbound.map((r) => r.msgId)).toEqual(['fresh'])
    expect(RETENTION_MS).toBe(7 * 24 * 3600 * 1000)
  })

  it('links the sender with a live code, after five wrong codes, and the code works once', async () => {
    const { service, links, repo } = setup()
    const { code } = await links.createUserCode(actor)
    for (let i = 0; i < 5; i++) expect((await service.handleEvent(text(`bad${i}`, `wrongcode${i}abcdefg`.slice(0, 16)))).outcome).toBe('link_instructions')
    const done = await service.handleEvent(text('good', ` ${code} `))
    expect(done.outcome).toBe('linked')
    expect(repo.links[0]).toMatchObject({ zaloUserId: 'z-1', userId: 'kc-1', role: 'farmer', htxCode: 'ST' })
    expect((await service.handleEvent(text('again', code, 'z-2'))).outcome).toBe('link_instructions')
    expect((await links.status('kc-1')).linked).toBe(true)
  })

  it('does not link with an expired code', async () => {
    const { service, links, setNow } = setup()
    const { code } = await links.createUserCode(actor)
    setNow(new Date(NOW.getTime() + 10 * 60 * 1000 + 1000))
    const later = new Date(NOW.getTime() + 10 * 60 * 1000 + 1000)
    expect((await service.handleEvent(text('late', code, 'z-1', later))).outcome).toBe('link_instructions')
  })

  it('keeps one active link per Zalo user and per member: a new link replaces the old', async () => {
    const { service, links, repo } = setup()
    await service.handleEvent(text('a', (await links.createUserCode(actor)).code, 'z-1'))
    await service.handleEvent(text('b', (await links.createUserCode(actor)).code, 'z-2'))
    expect(repo.links.filter((l) => !l.unlinkedAt).map((l) => l.zaloUserId)).toEqual(['z-2'])
  })

  it('gives the link instructions to an unlinked sender and hands a linked sender text to the intake seam', async () => {
    const { service, intake, links } = setup()
    const first = await service.handleEvent(text('m1', 'ghi nhật ký'))
    expect(first).toEqual({ outcome: 'link_instructions', reply: LINK_INSTRUCTIONS })
    expect(intake.texts).toEqual([])
    await service.handleEvent(text('m2', (await links.createUserCode(actor)).code))
    expect((await service.handleEvent(text('m3', 'cho ăn 5 kg'))).outcome).toBe('intake')
    expect(intake.texts).toEqual([['kc-1', 'cho ăn 5 kg']])
  })

  it('records an image as pending media and gives its caption to the intake of a linked sender', async () => {
    const { service, repo, intake, links } = setup()
    await service.handleEvent(text('m0', (await links.createUserCode(actor)).code))
    const result = await service.handleEvent({ msgId: 'img1', zaloUserId: 'z-1', kind: 'image', text: 'ao 3', imageUrl: 'https://cdn.example/x.jpg', timestampMs: NOW.getTime() })
    expect(result.outcome).toBe('image_pending')
    expect(repo.inbound.find((r) => r.msgId === 'img1')).toMatchObject({ mediaStatus: 'pending', imageUrl: 'https://cdn.example/x.jpg' })
    expect(intake.texts).toEqual([['kc-1', 'ao 3']])
  })

  it('does not queue a download for an unlinked sender image', async () => {
    const { service, repo } = setup()
    const r = await service.handleEvent({ msgId: 'i2', zaloUserId: 'z-9', kind: 'image', text: '', imageUrl: 'https://cdn.example/y.jpg', timestampMs: NOW.getTime() })
    expect(r.outcome).toBe('link_instructions')
    expect(repo.inbound[0]).toMatchObject({ mediaStatus: 'none', imageUrl: null })
  })

  it('ignores an event whose msg_id is empty or longer than 128 characters, and writes nothing', async () => {
    const { service, repo } = setup()
    expect((await service.handleEvent(text('x'.repeat(129), 'a'))).outcome).toBe('ignored')
    expect((await service.handleEvent(text('', 'a'))).outcome).toBe('ignored')
    expect((await service.handleEvent(text('x'.repeat(128), 'a'))).outcome).toBe('link_instructions')
    expect(repo.inbound).toHaveLength(1)
  })

  it('stores only the hash of a code', async () => {
    const { links, repo } = setup()
    const { code } = await links.createUserCode(actor)
    expect(Array.from(repo.codes.keys())).toEqual([hashLinkCode(code)])
  })
})

describe('ZaloLinkService', () => {
  it('unlinks and reports status', async () => {
    const { service, links } = setup()
    await service.handleEvent(text('m', (await links.createUserCode(actor)).code))
    expect((await links.status('kc-1')).linked).toBe(true)
    expect(await links.unlink('kc-1')).toBe(true)
    expect(await links.status('kc-1')).toEqual({ linked: false, linked_at: null })
    expect(await links.unlink('kc-1')).toBe(false)
  })
})
