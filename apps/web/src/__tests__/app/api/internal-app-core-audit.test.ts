/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// The route runs the real requireAppCaller; only the infrastructure behind it is replaced.
const mockFindManifest = jest.fn()
const mockIsEnabledFor = jest.fn()
jest.mock('@/infrastructure/db/repositories/prisma-installed-app-repository', () => ({
  PrismaInstalledAppRepository: jest.fn().mockImplementation(() => ({
    findManifest: (id: string) => mockFindManifest(id),
    isEnabledFor: (id: string, htx: string) => mockIsEnabledFor(id, htx),
  })),
}))
const mockVerify = jest.fn()
jest.mock('@/infrastructure/auth/agent-token-verifier', () => ({
  HTX_CODE_RE: /^[A-Z0-9_-]{1,20}$/,
  KeycloakUserTokenVerifier: jest.fn().mockImplementation(() => ({ verify: (token: string) => mockVerify(token) })),
}))
const mockFindByCode = jest.fn()
jest.mock('@/infrastructure/db/farm/PrismaHtxProfileRepository', () => ({
  PrismaHtxProfileRepository: jest.fn().mockImplementation(() => ({ findByCode: (code: string) => mockFindByCode(code) })),
}))
const mockRecord = jest.fn()
const mockList = jest.fn()
jest.mock('@/infrastructure/db/apps/PrismaAppAuditRepository', () => ({
  PrismaAppAuditRepository: jest.fn().mockImplementation(() => ({
    record: (...args: unknown[]) => mockRecord(...args),
    list: (...args: unknown[]) => mockList(...args),
  })),
}))

import { GET, POST } from '@/app/api/internal/app-core/[appId]/audit/events/route'

const SECRET = 'test-gateway-secret'
const HASH = 'cd'.repeat(32)
const at = new Date('2026-11-30T03:00:00.000Z')

function call(body: unknown, headers: Record<string, string> = { 'x-dxos-htx': 'TC' }, appId = 'db-app') {
  const req = new Request(`http://web/api/internal/app-core/${appId}/audit/events`, {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'x-dxos-gateway': SECRET, 'content-type': 'application/json', ...headers },
  })
  return POST(req, { params: Promise.resolve({ appId }) })
}
const valid = { op: 'TANK_CLEANED', subject: 'sample_tank:T1', details: { by: 'ca sáng' } }

beforeEach(() => {
  process.env.DXOS_INTERNAL_GATEWAY_SECRET = SECRET
  jest.clearAllMocks()
  mockFindManifest.mockResolvedValue({ id: 'db-app', requires: { core: '>=1.27.0', services: ['audit'] } })
  mockIsEnabledFor.mockResolvedValue(true)
  mockFindByCode.mockResolvedValue({ id: 'htx-tc' })
  mockVerify.mockResolvedValue({ sub: 'u-1', azp: 'nextjs-web', htxCode: 'TC', roles: ['manager'] })
  mockRecord.mockResolvedValue({ eventId: '41', eventHash: HASH, recordedAt: at })
})

describe('POST /api/internal/app-core/[appId]/audit/events', () => {
  it('app mode: 201 with the receipt, recorded under the app and the htx of the context', async () => {
    const res = await call(valid)
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ event_id: '41', event_hash: HASH, recorded_at: '2026-11-30T03:00:00.000Z' })
    expect(mockRecord).toHaveBeenCalledTimes(1)
    const [ctx, input] = mockRecord.mock.calls[0]
    expect(ctx).toMatchObject({ appId: 'db-app', htxCode: 'TC', actor: 'app:db-app', mode: 'app' })
    expect(input).toEqual(valid)
  })

  it('user mode: the actor is the user and the htx comes from the token', async () => {
    const res = await call(valid, { authorization: 'Bearer tok' })
    expect(res.status).toBe(201)
    expect(mockRecord.mock.calls[0][0]).toMatchObject({ htxCode: 'TC', actor: 'user:u-1', mode: 'user' })
  })

  it('an htx_code in the body, at the top level or in details, never reaches the repository as the htx', async () => {
    const res = await call({ ...valid, htx_code: 'LB', details: { htx_code: 'LB' } })
    expect(res.status).toBe(201)
    const [ctx, input] = mockRecord.mock.calls[0]
    expect(ctx.htxCode).toBe('TC')
    expect(input).toEqual({ op: 'TANK_CLEANED', subject: 'sample_tank:T1', details: { htx_code: 'LB' } })
    expect(input).not.toHaveProperty('htx_code')
  })

  it('a token of TC with x-dxos-htx LB is 403 HTX_MISMATCH and nothing is written', async () => {
    const res = await call(valid, { authorization: 'Bearer tok', 'x-dxos-htx': 'LB' })
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe('HTX_MISMATCH')
    expect(mockRecord).not.toHaveBeenCalled()
  })

  it('an app that did not declare audit is 403 SERVICE_NOT_DECLARED', async () => {
    mockFindManifest.mockResolvedValue({ id: 'db-app', requires: { core: '>=1.27.0' } })
    const res = await call(valid)
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe('SERVICE_NOT_DECLARED')
    expect(mockRecord).not.toHaveBeenCalled()
  })

  it('no x-dxos-htx without a bearer is 400 HTX_REQUIRED', async () => {
    const res = await call(valid, {})
    expect(res.status).toBe(400)
    expect((await res.json()).error.code).toBe('HTX_REQUIRED')
  })

  it('without the internal gateway secret nothing is looked up or written', async () => {
    const res = await call(valid, { 'x-dxos-gateway': 'wrong', 'x-dxos-htx': 'TC' })
    expect(res.status).toBe(403)
    expect(mockFindManifest).not.toHaveBeenCalled()
    expect(mockRecord).not.toHaveBeenCalled()
  })

  it.each([
    ['op too short', { ...valid, op: 'AB' }],
    ['op in lower case', { ...valid, op: 'tank' }],
    ['op with a space', { ...valid, op: 'TANK CLEANED' }],
    ['op longer than 40', { ...valid, op: 'A'.repeat(41) }],
    ['subject empty', { ...valid, subject: '' }],
    ['subject of 201 chars', { ...valid, subject: 'x'.repeat(201) }],
    ['details over 8 KB', { ...valid, details: { note: 'x'.repeat(8 * 1024) } }],
    ['details an array', { ...valid, details: [1] }],
    ['details a string', { ...valid, details: 'hi' }],
    ['details null', { ...valid, details: null }],
    ['body not JSON', '{nope'],
  ])('%s is 400 and nothing is written', async (_name, body) => {
    const res = await call(body)
    expect(res.status).toBe(400)
    expect(mockRecord).not.toHaveBeenCalled()
  })

  it.each([
    ['op', { ...valid, op: 'tank' }],
    ['subject', { ...valid, subject: '' }],
    ['details', { ...valid, details: [1] }],
  ])('a bad %s is VALIDATION_ERROR and the message names the field', async (field, body) => {
    const res = await call(body)
    expect(res.status).toBe(400)
    const { error } = await res.json()
    expect(error.code).toBe('VALIDATION_ERROR')
    expect(error.message).toContain(`'${field}'`)
  })

  it('a body that is not JSON names the first missing field', async () => {
    const res = await call('{nope')
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain("'op'")
  })

  it('a subject of 200 chars and details of exactly 8 KB are accepted', async () => {
    const overhead = Buffer.byteLength(JSON.stringify({ n: '' }))
    const res = await call({ ...valid, subject: 'x'.repeat(200), details: { n: 'x'.repeat(8 * 1024 - overhead) } })
    expect(res.status).toBe(201)
  })

  it('details may be omitted and is stored as an empty object', async () => {
    const res = await call({ op: valid.op, subject: valid.subject })
    expect(res.status).toBe(201)
    expect(mockRecord.mock.calls[0][1].details).toEqual({})
  })
})

describe('GET /api/internal/app-core/[appId]/audit/events', () => {
  const event = {
    eventId: '41', op: 'TANK_CLEANED', subject: 'sample_tank:T1', details: { by: 'ca sáng' }, actor: 'app:db-app',
    recordedAt: at, eventHash: HASH, prevHash: 'ef'.repeat(32),
  }

  function read(query: string, headers: Record<string, string> = { 'x-dxos-htx': 'TC' }, appId = 'db-app') {
    const req = new Request(`http://web/api/internal/app-core/${appId}/audit/events${query}`, {
      method: 'GET',
      headers: { 'x-dxos-gateway': SECRET, ...headers },
    })
    return GET(req, { params: Promise.resolve({ appId }) })
  }

  beforeEach(() => mockList.mockResolvedValue({ events: [event], chainIntact: true }))

  it('maps the events and the chain verdict; the repository gets the appId and htxCode of the context only', async () => {
    const res = await read('?subject=sample_tank%3AT1&limit=5')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      data: {
        events: [{
          event_id: '41', op: 'TANK_CLEANED', subject: 'sample_tank:T1', details: { by: 'ca sáng' }, actor: 'app:db-app',
          recorded_at: '2026-11-30T03:00:00.000Z', event_hash: HASH, prev_hash: 'ef'.repeat(32),
        }],
        chain_intact: true,
      },
    })
    expect(mockList).toHaveBeenCalledWith({ appId: 'db-app', htxCode: 'TC' }, 'sample_tank:T1', 5)
  })

  it('a broken chain is reported as chain_intact false', async () => {
    mockList.mockResolvedValue({ events: [event], chainIntact: false })
    expect((await (await read('?subject=s')).json()).data.chain_intact).toBe(false)
  })

  it('limit defaults to 20 and 1 and 100 are accepted', async () => {
    await read('?subject=s')
    await read('?subject=s&limit=1')
    await read('?subject=s&limit=100')
    expect(mockList.mock.calls.map((c) => c[2])).toEqual([20, 1, 100])
  })

  it('the htx and app in the query or headers other than the context never reach the repository', async () => {
    await read('?subject=s&htx_code=LB&app_id=other')
    expect(mockList).toHaveBeenCalledWith({ appId: 'db-app', htxCode: 'TC' }, 's', 20)
  })

  it.each([
    ['subject', ''],
    ['subject', '?subject='],
    ['subject', `?subject=${'x'.repeat(201)}`],
    ['limit', '?subject=s&limit=0'],
    ['limit', '?subject=s&limit=101'],
    ['limit', '?subject=s&limit=abc'],
    ['limit', '?subject=s&limit=1.5'],
    ['limit', '?subject=s&limit='],
  ])('a bad %s (%s) is VALIDATION_ERROR naming the field and nothing is read', async (field, query) => {
    const res = await read(query)
    expect(res.status).toBe(400)
    const { error } = await res.json()
    expect(error.code).toBe('VALIDATION_ERROR')
    expect(error.message).toContain(`'${field}'`)
    expect(mockList).not.toHaveBeenCalled()
  })

  it('an app that did not declare audit is 403 SERVICE_NOT_DECLARED and nothing is read', async () => {
    mockFindManifest.mockResolvedValue({ id: 'db-app', requires: { core: '>=1.27.0' } })
    const res = await read('?subject=s')
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe('SERVICE_NOT_DECLARED')
    expect(mockList).not.toHaveBeenCalled()
  })

  it('without the internal gateway secret nothing is read', async () => {
    const res = await read('?subject=s', { 'x-dxos-gateway': 'wrong', 'x-dxos-htx': 'TC' })
    expect(res.status).toBe(403)
    expect(mockList).not.toHaveBeenCalled()
  })

  it('user mode: the htx of the token is the one used', async () => {
    mockVerify.mockResolvedValue({ sub: 'u-1', azp: 'nextjs-web', htxCode: 'LB', roles: ['manager'] })
    mockFindByCode.mockResolvedValue({ id: 'htx-lb' })
    await read('?subject=s', { authorization: 'Bearer tok', 'x-dxos-htx': 'LB' })
    expect(mockList).toHaveBeenCalledWith({ appId: 'db-app', htxCode: 'LB' }, 's', 20)
  })
})
