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
jest.mock('@/infrastructure/auth/agent-token-verifier', () => ({
  HTX_CODE_RE: /^[A-Z0-9_-]{1,20}$/,
  KeycloakUserTokenVerifier: jest.fn().mockImplementation(() => ({ verify: jest.fn() })),
}))
const mockFindByCode = jest.fn()
jest.mock('@/infrastructure/db/farm/PrismaHtxProfileRepository', () => ({
  PrismaHtxProfileRepository: jest.fn().mockImplementation(() => ({ findByCode: (code: string) => mockFindByCode(code) })),
}))

// A fake notifier with a fake clock: it keeps the 30-an-hour window per (app, cooperative) the way the real one does in SQL.
const clock = { now: 0 }
const sent: { ctx: { appId: string; htxCode: string; htxProfileId: string }; notification: Record<string, unknown> }[] = []
const mockSend = jest.fn(async (ctx: { appId: string; htxCode: string; htxProfileId: string }, notification: Record<string, unknown>) => {
  const windowStart = clock.now - 3_600_000
  const recent = sent.filter((s) => s.ctx.appId === ctx.appId && s.ctx.htxCode === ctx.htxCode && (s.notification.at as number) > windowStart)
  if (recent.length >= 30) return { limited: true as const }
  sent.push({ ctx, notification: { ...notification, at: clock.now } })
  return { limited: false as const, queued: { in_app: 3, telegram: 1 } }
})
jest.mock('@/infrastructure/apps/CoreAppNotifier', () => ({
  CoreAppNotifier: jest.fn().mockImplementation(() => ({ send: (...args: Parameters<typeof mockSend>) => mockSend(...args) })),
}))

import { POST } from '@/app/api/internal/app-core/[appId]/notifications/route'

const SECRET = 'test-gateway-secret'
const APP = 'hello-node'

function call(body: unknown, htx = 'TC') {
  const req = new Request(`http://web/api/internal/app-core/${APP}/notifications`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'x-dxos-gateway': SECRET, 'x-dxos-htx': htx, 'content-type': 'application/json' },
  })
  return POST(req, { params: Promise.resolve({ appId: APP }) })
}
const valid = {
  audience: { roles: ['manager'] },
  title_vi: 'Bể T1 cạn nước',
  body_vi: 'Mực nước 12 cm, dưới ngưỡng 20 cm.',
  link: '/manager/apps/hello-node/tanks/T1',
  channels: ['in_app', 'telegram'],
}

beforeEach(() => {
  process.env.DXOS_INTERNAL_GATEWAY_SECRET = SECRET
  jest.clearAllMocks()
  clock.now = 10_000_000
  sent.length = 0
  mockFindManifest.mockResolvedValue({ id: APP, name: 'Trại tôm', requires: { core: '>=1.27.0', services: ['notify'] } })
  mockIsEnabledFor.mockResolvedValue(true)
  mockFindByCode.mockImplementation(async (code: string) => ({ id: `htx-${code.toLowerCase()}` }))
})

describe('POST /notifications', () => {
  it('202 with what was queued; the app, cooperative and profile come from the context', async () => {
    const res = await call(valid)
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ queued: { in_app: 3, telegram: 1 } })
    const [ctx, notification] = mockSend.mock.calls[0]
    expect(ctx).toMatchObject({ appId: APP, htxCode: 'TC', htxProfileId: 'htx-tc' })
    expect(notification).toEqual({
      audience: { roles: ['manager'] }, title: 'Bể T1 cạn nước', body: 'Mực nước 12 cm, dưới ngưỡng 20 cm.',
      link: '/manager/apps/hello-node/tanks/T1', channels: ['in_app', 'telegram'],
    })
  })

  it('accepts a list of users and no link', async () => {
    const { link: _link, ...rest } = valid
    const res = await call({ ...rest, audience: { users: ['u-1', 'u-2'] }, channels: ['in_app'] })
    expect(res.status).toBe(202)
    expect(mockSend.mock.calls[0][1]).toMatchObject({ audience: { users: ['u-1', 'u-2'] }, channels: ['in_app'] })
  })

  it('accepts the zalo channel next to the others, and rejects a fourth kind', async () => {
    const ok = await call({ ...valid, channels: ['in_app', 'telegram', 'zalo'] })
    expect(ok.status).toBe(202)
    expect(mockSend.mock.calls[0][1]).toMatchObject({ channels: ['in_app', 'telegram', 'zalo'] })
    expect((await call({ ...valid, channels: ['zalo', 'sms'] })).status).toBe(400)
  })

  it('takes the cooperative from the context: an htx_code in the body is ignored', async () => {
    await call({ ...valid, htx_code: 'LB' })
    expect(mockSend.mock.calls[0][0].htxCode).toBe('TC')
  })

  it.each([
    ['a link in another app\'s area', { link: '/manager/apps/other-app/x' }, 'link'],
    ['an app id that only starts like ours', { link: '/manager/apps/hello-node-evil/x' }, 'link'],
    ['an absolute URL', { link: 'https://evil.example' }, 'link'],
    ['a protocol-relative URL', { link: '//evil.example' }, 'link'],
    ['a link that climbs out of the app area', { link: '/manager/apps/hello-node/../../admin' }, 'link'],
    ['an encoded dot segment', { link: '/manager/apps/hello-node/%2e%2e/admin' }, 'link'],
    ['a backslash in the link', { link: '/manager/apps/hello-node/\\evil' }, 'link'],
    ['a link outside /apps/', { link: '/manager/dashboard' }, 'link'],
    ['a title of 81 characters', { title_vi: 'a'.repeat(81) }, 'title_vi'],
    ['a body of 501 characters', { body_vi: 'a'.repeat(501) }, 'body_vi'],
    ['21 users', { audience: { users: Array.from({ length: 21 }, (_, i) => `u-${i}`) } }, 'audience'],
    ['an unknown role', { audience: { roles: ['superadmin'] } }, 'audience'],
    ['an unknown channel', { channels: ['sms'] }, 'channels'],
    ['no channel', { channels: [] }, 'channels'],
    ['both roles and users', { audience: { roles: ['manager'], users: ['u-1'] } }, 'audience'],
    ['an empty audience', { audience: {} }, 'audience'],
  ])('400 for %s, naming the field, and nothing is sent', async (_name, patch, field) => {
    const res = await call({ ...valid, ...patch })
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain(field)
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('accepts a title of 80 and a body of 500 characters and a link in every role area', async () => {
    for (const role of ['manager', 'officer', 'accountant', 'farmer']) {
      const res = await call({ ...valid, title_vi: 'a'.repeat(80), body_vi: 'b'.repeat(500), link: `/${role}/apps/${APP}` })
      expect(res.status).toBe(202)
    }
  })

  it('429 for the 31st notification of one app for one cooperative inside an hour; another cooperative is not affected', async () => {
    for (let i = 0; i < 30; i++) expect((await call(valid)).status).toBe(202)
    const limited = await call(valid)
    expect(limited.status).toBe(429)
    expect((await limited.json()).error.code).toBe('RATE_LIMITED')
    expect((await call(valid, 'LB')).status).toBe(202)
    clock.now += 3_600_001 // the window moved on
    expect((await call(valid)).status).toBe(202)
  })

  it('202 with telegram 0 when the cooperative has no Telegram link', async () => {
    mockSend.mockResolvedValueOnce({ limited: false, queued: { in_app: 2, telegram: 0 } })
    const res = await call(valid)
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ queued: { in_app: 2, telegram: 0 } })
  })

  it('403 SERVICE_NOT_DECLARED when the app did not declare notify', async () => {
    mockFindManifest.mockResolvedValue({ id: APP, requires: { services: ['audit'] } })
    expect((await call(valid)).status).toBe(403)
    expect(mockSend).not.toHaveBeenCalled()
  })
})
