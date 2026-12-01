/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { CS_MAX_ATTEMPTS, ZaloCsOutbox } from '@/application/zalo/ZaloCsOutbox'
import type { CsOutboxRow } from '@/domain/zalo/ports/ZaloCsOutboxRepository'

const NOW = new Date('2026-12-01T10:00:00Z')
const row = (over: Partial<CsOutboxRow> = {}): CsOutboxRow => ({ id: 'r1', htxCode: 'ST', zaloUserId: 'z1', kind: 'result', text: 'Đã ghi: x', status: 'leased', attempts: 1, ...over })

function make(found: CsOutboxRow | null, claimed: CsOutboxRow[] = []) {
  const repo = {
    insertLinkHelp: jest.fn(async () => true), insert: jest.fn(async () => undefined), claimDue: jest.fn(async () => claimed), find: jest.fn(async () => found),
    markSent: jest.fn(async () => undefined), markFailed: jest.fn(async () => undefined), markRetry: jest.fn(async () => undefined), markSkipped: jest.fn(async () => undefined),
  }
  const inApp = jest.fn(async () => undefined)
  const linkOf = jest.fn(async () => ({ userId: 'u-st', htxCode: 'ST' }))
  return { repo, inApp, linkOf, outbox: new ZaloCsOutbox({ repo, inApp, linkOf, now: () => NOW }) }
}

describe('ZaloCsOutbox', () => {
  it('enqueue cuts the text to 2000 characters and drops an empty one', async () => {
    const { repo, outbox } = make(null)
    await outbox.enqueue([{ htxCode: 'ST', zaloUserId: 'z1', kind: 'chat', text: 'a'.repeat(2500) }, { htxCode: 'ST', zaloUserId: 'z1', kind: 'chat', text: '  ' }])
    expect(repo.insert).toHaveBeenCalledWith([expect.objectContaining({ text: 'a'.repeat(2000) })])
    expect((repo.insert.mock.calls[0] as unknown as unknown[][])[0]).toHaveLength(1)
  })

  it('lease returns id, zalo_user_id and text, and fails a row past 6 attempts', async () => {
    const { repo, outbox } = make(null, [row({ attempts: 2 }), row({ id: 'r2', attempts: CS_MAX_ATTEMPTS + 1 })])
    expect(await outbox.lease(5)).toEqual({ items: [{ id: 'r1', zalo_user_id: 'z1', text: 'Đã ghi: x' }] })
    expect(repo.markFailed).toHaveBeenCalledWith('r2', 'MAX_ATTEMPTS')
  })

  it('ok marks sent with the message id', async () => {
    const { repo, outbox } = make(row())
    expect(await outbox.recordResult('r1', { ok: true, zalo_msg_id: 'm9' })).toBe('sent')
    expect(repo.markSent).toHaveBeenCalledWith('r1', 'm9')
  })

  it.each([[1, 5], [2, 10], [3, 20], [8, 900]])('attempt %i backs off %i s, with no quiet hours', async (attempts, seconds) => {
    const { repo, outbox } = make(row({ attempts: Math.min(attempts, 5) }))
    if (attempts === 8) repo.find.mockResolvedValue(row({ attempts: 5 }))
    const expected = attempts === 8 ? 5 * 2 ** 4 : seconds
    expect(await outbox.recordResult('r1', { ok: false, error: 'x' })).toBe('pending')
    expect(repo.markRetry).toHaveBeenCalledWith('r1', 'x', new Date(NOW.getTime() + expected * 1000))
  })

  it('retry_after_seconds wins over the doubling', async () => {
    const { repo, outbox } = make(row({ attempts: 1 }))
    await outbox.recordResult('r1', { ok: false, error: 'x', retry_after_seconds: 42 })
    expect(repo.markRetry).toHaveBeenCalledWith('r1', 'x', new Date(NOW.getTime() + 42_000))
  })

  it('the 6th failed attempt ends as failed; a permanent error ends at once', async () => {
    const sixth = make(row({ attempts: 6 }))
    expect(await sixth.outbox.recordResult('r1', { ok: false, error: 'x' })).toBe('failed')
    const permanent = make(row({ attempts: 1 }))
    expect(await permanent.outbox.recordResult('r1', { ok: false, error: 'x', permanent: true })).toBe('failed')
    expect(permanent.repo.markRetry).not.toHaveBeenCalled()
  })

  it('out of window skips the row and tells the requester in the app for a result', async () => {
    const { repo, inApp, outbox } = make(row())
    expect(await outbox.recordResult('r1', { ok: false, error: 'window', out_of_window: true })).toBe('skipped')
    expect(repo.markSkipped).toHaveBeenCalledWith('r1', 'OUT_OF_WINDOW')
    expect(inApp).toHaveBeenCalledWith('u-st', 'ST', expect.any(String), 'Đã ghi: x')
  })

  it('out of window for a chat reply or a plugin notice sends nothing in the app', async () => {
    for (const kind of ['chat', 'plugin_notify'] as const) {
      const { inApp, outbox } = make(row({ kind }))
      await outbox.recordResult('r1', { ok: false, error: 'w', out_of_window: true })
      expect(inApp).not.toHaveBeenCalled()
    }
  })

  it('unknown row is null; a row no longer leased keeps its status', async () => {
    expect(await make(null).outbox.recordResult('r1', { ok: true })).toBeNull()
    const done = make(row({ status: 'sent' }))
    expect(await done.outbox.recordResult('r1', { ok: false, error: 'x' })).toBe('sent')
    expect(done.repo.markRetry).not.toHaveBeenCalled()
  })

  it('a platform reply (link help) is queued with no cooperative, at most one per Zalo user in 10 minutes', async () => {
    const { repo, outbox } = make(null)
    expect(await outbox.enqueueLinkHelp('z1', 'Hãy liên kết')).toBe(true)
    expect(repo.insertLinkHelp).toHaveBeenCalledWith('z1', 'Hãy liên kết', new Date(NOW.getTime() - 10 * 60 * 1000))
    repo.insertLinkHelp.mockResolvedValueOnce(false)
    expect(await outbox.enqueueLinkHelp('z1', 'Hãy liên kết')).toBe(false)
  })

  it('the linked confirmation is a link_done row under the link cooperative', async () => {
    const { repo, outbox } = make(null)
    await outbox.enqueue([{ htxCode: 'ST', zaloUserId: 'z1', kind: 'link_done', text: 'Đã liên kết' }])
    expect(repo.insert).toHaveBeenCalledWith([{ htxCode: 'ST', zaloUserId: 'z1', kind: 'link_done', text: 'Đã liên kết' }])
  })

  it('a leased platform row (no cooperative) reaches the relay like any other, and a result on it sends nothing in the app', async () => {
    const platform = row({ htxCode: null, kind: 'link_help' as never })
    const { inApp, outbox, repo } = make(platform, [platform])
    expect((await outbox.lease(5)).items).toHaveLength(1)
    await outbox.recordResult('r1', { ok: false, error: 'w', out_of_window: true })
    expect(repo.markSkipped).toHaveBeenCalled()
    expect(inApp).not.toHaveBeenCalled()
  })
})
