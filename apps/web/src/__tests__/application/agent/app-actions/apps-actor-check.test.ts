/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { AppsActorClient } from '@/application/agent/app-actions/apps-actor-client'
import { AppCheckUnavailableError } from '@/application/agent/app-actions/AppCheckUnavailableError'

const actor = { userId: 'u-9', role: 'manager' as const, htxCode: 'ST' }
const json = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body })
const token = json(200, { access_token: 'tok', expires_in: 300 })

function makeClient(answer: unknown) {
  const calls: { url: string; init: RequestInit }[] = []
  const queue = [token, answer]
  const fetchImpl = jest.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    const next = queue.shift()
    if (typeof next === 'function') return (next as (init: RequestInit) => Promise<unknown>)(init)
    return next as Response
  })
  const env = { CORE_GATEWAY_URL: 'http://gw:9081', DXOS_APPS_ACTOR_SECRET: 's3' }
  const client = new AppsActorClient(fetchImpl as unknown as typeof fetch, async () => '', env, () => 1_000_000)
  return { client, calls }
}

const call = { appId: 'shrimp-farm', checksPath: '/agent/checks', name: 'pond_active', payload: { pond_code: 'A1', amount_kg: 20 }, actor }

describe('AppsActorClient.check', () => {
  it('sends a GET with the acting headers, no body and no redirect following, and returns the answer', async () => {
    const { client, calls } = makeClient(json(200, { ok: false, reason_vi: 'Ao A1 đã ngừng nuôi.' }))
    await expect(client.check(call)).resolves.toEqual({ ok: false, reasonVi: 'Ao A1 đã ngừng nuôi.' })
    const [, request] = calls
    expect(request.url).toBe('http://gw:9081/apps/shrimp-farm/agent/checks/pond_active?pond_code=A1&amount_kg=20')
    expect(request.init.method).toBe('GET')
    expect(request.init.redirect).toBe('manual')
    expect(request.init.body).toBeUndefined()
    const headers = request.init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer tok')
    expect([headers['X-DXOS-Acting-Sub'], headers['X-DXOS-Acting-Role'], headers['X-DXOS-Acting-Htx']]).toEqual(['u-9', 'manager', 'ST'])
    expect(request.init.signal).toBeInstanceOf(AbortSignal)
  })

  it('accepts ok true and an empty reason', async () => {
    const { client } = makeClient(json(200, { ok: true }))
    await expect(client.check(call)).resolves.toEqual({ ok: true, reasonVi: '' })
  })

  it('round-trips Vietnamese text and reserved characters in the query, and leaves out _labels', async () => {
    const value = 'Thức ăn số 2 & 3/4'
    const { client, calls } = makeClient(json(200, { ok: true }))
    await client.check({ ...call, payload: { note: value, flag: true, _labels: { pond: 'x' } } as never })
    const query = new URL(calls[1].url).searchParams
    expect(query.get('note')).toBe(value)
    expect(query.get('flag')).toBe('true')
    expect(Array.from(query.keys())).toEqual(['note', 'flag'])
    expect(calls[1].url).not.toContain(' ')
    expect(calls[1].url.split('?')[1]).toContain('%26') // the & of the value does not split the query
  })

  it('does not double the slash of a checks path that ends with one', async () => {
    const { client, calls } = makeClient(json(200, { ok: true }))
    await client.check({ ...call, checksPath: '/agent/checks/' })
    expect(calls[1].url).toBe('http://gw:9081/apps/shrimp-farm/agent/checks/pond_active?pond_code=A1&amount_kg=20')
  })

  const bad: [string, unknown][] = [
    ['a 200 that is not JSON', { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <') } }],
    ['a 200 without ok', json(200, { reason_vi: 'x' })],
    ['a 200 with a non-boolean ok', json(200, { ok: 'yes' })],
    ['a 200 with a null body', json(200, null)],
    ['a 302', json(302, {})],
    ['a 404', json(404, { ok: true })],
    ['a 500', json(500, { ok: true })],
  ]
  it.each(bad)('is unavailable on %s', async (_name, answer) => {
    const { client } = makeClient(answer)
    await expect(client.check(call)).rejects.toBeInstanceOf(AppCheckUnavailableError)
  })

  it('is unavailable on a network error', async () => {
    const { client } = makeClient(async () => {
      throw new TypeError('fetch failed')
    })
    await expect(client.check(call)).rejects.toBeInstanceOf(AppCheckUnavailableError)
  })

  it('is unavailable when there is no actor secret, with no request', async () => {
    const fetchImpl = jest.fn()
    const client = new AppsActorClient(fetchImpl as unknown as typeof fetch, async () => '', { CORE_GATEWAY_URL: 'http://gw' }, () => 1)
    await expect(client.check(call)).rejects.toBeInstanceOf(AppCheckUnavailableError)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('gives up on an answer that comes after 3.1 seconds', async () => {
    const slow = (init: RequestInit) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(json(200, { ok: true })), 3_100)
        init.signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          reject(init.signal?.reason)
        })
      })
    const { client } = makeClient(slow)
    const started = Date.now()
    await expect(client.check(call)).rejects.toBeInstanceOf(AppCheckUnavailableError)
    expect(Date.now() - started).toBeLessThan(3_100)
  }, 10_000)
})

describe('AppsActorClient.call with a requester (actor v2)', () => {
  const requestedBy = { sub: 'kc-1', name: '100% + 50% Nguyễn Thị Hoa & Co', role: 'farmer' as const, at: '2026-12-01T03:04:05.000Z' }
  const run = (extra: object) => {
    const { client, calls } = makeClient(json(200, { done: true }))
    return client.call({ appId: 'a', path: '/p', body: {}, approver: actor, ...extra }).then(() => calls[1].init.headers as Record<string, string>)
  }

  it('sends the four headers, the name percent-encoded so it survives HTTP', async () => {
    const headers = await run({ requestedBy })
    expect(headers['X-DXOS-Requested-By-Sub']).toBe('kc-1')
    expect(headers['X-DXOS-Requested-By-Role']).toBe('farmer')
    expect(headers['X-DXOS-Requested-At']).toBe('2026-12-01T03:04:05.000Z')
    expect(headers['X-DXOS-Requested-By-Name']).toBe(encodeURIComponent(requestedBy.name))
    expect(decodeURIComponent(headers['X-DXOS-Requested-By-Name'])).toBe(requestedBy.name)
    expect(/^[\x20-\x7e]*$/.test(headers['X-DXOS-Requested-By-Name'])).toBe(true)
  })

  it('sends none of them without a requester', async () => {
    const headers = await run({})
    expect(Object.keys(headers).filter((h) => h.includes('Requested'))).toEqual([])
  })
})
