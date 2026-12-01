/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { GET as getCs } from '@/app/api/internal/zalo/cs-outbox/route'
import { POST as postResult } from '@/app/api/internal/zalo/cs-outbox/[id]/result/route'
import { requireZaloCaller } from '@/lib/api/internal-zalo-auth'

const outbox = { lease: jest.fn(), recordResult: jest.fn() }
const expire = jest.fn()
jest.mock('@/lib/api/internal-zalo-auth', () => ({ requireZaloCaller: jest.fn() }))
jest.mock('@/application/zalo/zalo-services', () => ({ zaloCsOutbox: () => outbox }))
jest.mock('@/application/telegram/telegram-services', () => ({ assistantRequests: () => ({ expire }) }))

const NO_PARAMS = { params: Promise.resolve({}) }
const ID = '8d6f8a0e-5b0a-4b7a-9c47-0a1f8f2f0001'
const call = (body: unknown) => postResult(new Request('http://x/r', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ id: ID }) })

beforeEach(() => {
  jest.clearAllMocks()
  expire.mockResolvedValue([])
  outbox.lease.mockResolvedValue({ items: [{ id: ID, zalo_user_id: 'z1', text: 'Đã ghi: x' }] })
  outbox.recordResult.mockResolvedValue('sent')
})

describe('GET /api/internal/zalo/cs-outbox', () => {
  it('leases with the limit and answers {data:{items}}', async () => {
    const res = await getCs(new Request('http://x/api/internal/zalo/cs-outbox?limit=5'), NO_PARAMS)
    expect(outbox.lease).toHaveBeenCalledWith(5, 60)
    expect(await res.json()).toEqual({ data: { items: [{ id: ID, zalo_user_id: 'z1', text: 'Đã ghi: x' }] } })
  })

  it('an out-of-range limit falls back to 10 and the service caller is required first', async () => {
    await getCs(new Request('http://x/api/internal/zalo/cs-outbox?limit=99'), NO_PARAMS)
    expect(outbox.lease).toHaveBeenCalledWith(10, 60)
    expect(requireZaloCaller).toHaveBeenCalled()
  })

  it('expires only the Zalo assistant requests, never the Telegram ones', async () => {
    await getCs(new Request('http://x/api/internal/zalo/cs-outbox'), NO_PARAMS)
    expect(expire).toHaveBeenCalledWith(expect.any(Date), 'zalo')
  })

  it('a failing expiry of assistant requests does not fail the lease', async () => {
    expire.mockRejectedValue(new Error('db'))
    expect((await getCs(new Request('http://x/api/internal/zalo/cs-outbox'), NO_PARAMS)).status).toBe(200)
  })

  it('a refused caller gets no rows', async () => {
    ;(requireZaloCaller as jest.Mock).mockRejectedValueOnce(new Error('nope'))
    expect((await getCs(new Request('http://x/api/internal/zalo/cs-outbox'), NO_PARAMS)).status).toBeGreaterThanOrEqual(400)
    expect(outbox.lease).not.toHaveBeenCalled()
  })
})

describe('POST /api/internal/zalo/cs-outbox/{id}/result', () => {
  it('passes ok and the message id', async () => {
    const res = await call({ ok: true, zalo_msg_id: 'm1' })
    expect(outbox.recordResult).toHaveBeenCalledWith(ID, { ok: true, zalo_msg_id: 'm1' })
    expect(await res.json()).toEqual({ data: { status: 'sent' } })
  })

  it('passes out_of_window, permanent and retry_after_seconds', async () => {
    await call({ ok: false, error: 'window', out_of_window: true })
    await call({ ok: false, error: 'x', retry_after_seconds: 30, permanent: false })
    expect(outbox.recordResult).toHaveBeenNthCalledWith(1, ID, { ok: false, error: 'window', out_of_window: true })
    expect(outbox.recordResult).toHaveBeenNthCalledWith(2, ID, { ok: false, error: 'x', retry_after_seconds: 30, permanent: false })
  })

  it('400 for a failure without an error text, 404 for an unknown row', async () => {
    expect((await call({ ok: false })).status).toBe(400)
    outbox.recordResult.mockResolvedValueOnce(null)
    expect((await call({ ok: true })).status).toBe(404)
  })
})
