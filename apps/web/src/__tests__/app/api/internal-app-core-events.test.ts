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

// A fake emitter with a fake clock: it keeps the 300-an-hour window per (app, cooperative) the way the real one does in SQL.
const clock = { now: 0 }
const emitted: { appId: string; htxCode: string; at: number }[] = []
const mockEmit = jest.fn(async (ctx: { appId: string; htxCode: string }, _event: Record<string, unknown>) => {
  const recent = emitted.filter((e) => e.appId === ctx.appId && e.htxCode === ctx.htxCode && e.at > clock.now - 3_600_000)
  if (recent.length >= 300) return { limited: true as const }
  emitted.push({ appId: ctx.appId, htxCode: ctx.htxCode, at: clock.now })
  return { limited: false as const, id: emitted.length }
})
jest.mock('@/infrastructure/apps/CoreAppEventEmitter', () => ({
  CoreAppEventEmitter: jest.fn().mockImplementation(() => ({ emit: (...args: Parameters<typeof mockEmit>) => mockEmit(...args) })),
}))

import { POST } from '@/app/api/internal/app-core/[appId]/events/route'

const SECRET = 'test-gateway-secret'
const APP = 'shrimp-ponds'

function call(body: unknown, headers: Record<string, string> = { 'x-dxos-htx': 'TC' }) {
  const req = new Request(`http://web/api/internal/app-core/${APP}/events`, {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'x-dxos-gateway': SECRET, 'content-type': 'application/json', ...headers },
  })
  return POST(req, { params: Promise.resolve({ appId: APP }) })
}
const valid = { topic: 'pond.drained', subject: 'pond:T1', payload: { pond_id: 'T1', level_cm: 12 } }

beforeEach(() => {
  process.env.DXOS_INTERNAL_GATEWAY_SECRET = SECRET
  jest.clearAllMocks()
  clock.now = 10_000_000
  emitted.length = 0
  mockFindManifest.mockResolvedValue({ id: APP, requires: { core: '>=1.32.0', services: ['events'] } })
  mockIsEnabledFor.mockResolvedValue(true)
  mockFindByCode.mockImplementation(async (code: string) => ({ id: `htx-${code.toLowerCase()}` }))
  mockVerify.mockResolvedValue({ sub: 'u-1', azp: 'nextjs-web', htxCode: 'TC', roles: ['manager'] })
})

describe('POST /api/internal/app-core/[appId]/events', () => {
  it('app mode: 201 with the id and the stored topic, prefixed app.<id>., for the cooperative of the context', async () => {
    const res = await call(valid)
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ id: 1, topic: 'app.shrimp-ponds.pond.drained' })
    const [ctx, event] = mockEmit.mock.calls[0]
    expect(ctx).toMatchObject({ appId: APP, htxCode: 'TC', mode: 'app' })
    expect(event).toEqual({ topic: 'app.shrimp-ponds.pond.drained', subject: 'pond:T1', payload: { pond_id: 'T1', level_cm: 12 } })
  })

  it('user mode: the cooperative comes from the token', async () => {
    const res = await call({ topic: 'harvest' }, { authorization: 'Bearer tok' })
    expect(res.status).toBe(201)
    expect(mockEmit.mock.calls[0][0]).toMatchObject({ htxCode: 'TC', mode: 'user', actor: 'user:u-1' })
    expect(mockEmit.mock.calls[0][1]).toEqual({ topic: 'app.shrimp-ponds.harvest', subject: null, payload: {} })
  })

  it('an htx_code in the body goes nowhere; the cooperative is the one of the context', async () => {
    await call({ ...valid, htx_code: 'LB', payload: { htx_code: 'LB' } })
    const [ctx, event] = mockEmit.mock.calls[0]
    expect(ctx.htxCode).toBe('TC')
    expect(event).not.toHaveProperty('htx_code')
  })

  it('the prefix is forced: a topic that tries to name another app or a core topic is stored under this app', async () => {
    await call({ topic: 'core.notification' })
    expect(mockEmit.mock.calls[0][1].topic).toBe('app.shrimp-ponds.core.notification')
  })

  it('another cooperative in X-Dxos-Htx that the app is not enabled for is 403 APP_NOT_ENABLED', async () => {
    mockIsEnabledFor.mockImplementation(async (_app: string, htx: string) => htx === 'TC')
    const res = await call(valid, { 'x-dxos-htx': 'LB' })
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe('APP_NOT_ENABLED')
    expect(mockEmit).not.toHaveBeenCalled()
  })

  it('a token of TC with x-dxos-htx LB is 403 HTX_MISMATCH', async () => {
    const res = await call(valid, { authorization: 'Bearer tok', 'x-dxos-htx': 'LB' })
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe('HTX_MISMATCH')
    expect(mockEmit).not.toHaveBeenCalled()
  })

  it('an app that did not declare events is 403 SERVICE_NOT_DECLARED', async () => {
    mockFindManifest.mockResolvedValue({ id: APP, requires: { services: ['notify'] } })
    const res = await call(valid)
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe('SERVICE_NOT_DECLARED')
    expect(mockEmit).not.toHaveBeenCalled()
  })

  it.each([
    ['an upper-case topic', { topic: 'Pond.Drained' }, 'topic'],
    ['three segments (the stored topic would have five)', { topic: 'a.b.c' }, 'topic'],
    ['an empty topic', { topic: '' }, 'topic'],
    ['no topic', { subject: 's' }, 'topic'],
    ['a topic starting with a digit', { topic: '1pond' }, 'topic'],
    ['a topic with a space', { topic: 'pond drained' }, 'topic'],
    ['a subject of 201 characters', { topic: 'x', subject: 'a'.repeat(201) }, 'subject'],
    ['a payload that is a list', { topic: 'x', payload: [1] }, 'payload'],
    ['a payload that is a string', { topic: 'x', payload: 'abc' }, 'payload'],
    ['a payload of more than 4096 bytes', { topic: 'x', payload: { k: 'a'.repeat(4097) } }, 'payload'],
  ])('400 for %s, naming the field, and nothing is emitted', async (_name, body, field) => {
    const res = await call(body)
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain(field)
    expect(mockEmit).not.toHaveBeenCalled()
  })

  it('accepts two segments and a payload of 4000 bytes', async () => {
    expect((await call({ topic: 'a-b_c.d9', payload: { k: 'a'.repeat(3980) } })).status).toBe(201)
  })

  it('429 for the 301st event of one app for one cooperative inside an hour; another cooperative is not affected', async () => {
    for (let i = 0; i < 300; i++) expect((await call(valid)).status).toBe(201)
    const limited = await call(valid)
    expect(limited.status).toBe(429)
    expect((await limited.json()).error.code).toBe('RATE_LIMITED')
    expect((await call(valid, { 'x-dxos-htx': 'LB' })).status).toBe(201)
    clock.now += 3_600_001 // the window moved on
    expect((await call(valid)).status).toBe(201)
  })
})
