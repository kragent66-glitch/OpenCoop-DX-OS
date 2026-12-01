/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// The route runs the real auth helper and the real service; only the infrastructure behind them is replaced.
const mockFindManifest = jest.fn()
const mockIsEnabledFor = jest.fn()
jest.mock('@/infrastructure/db/repositories/prisma-installed-app-repository', () => ({
  PrismaInstalledAppRepository: jest.fn().mockImplementation(() => ({
    findManifest: (id: string) => mockFindManifest(id),
    isEnabledFor: (id: string, htx: string) => mockIsEnabledFor(id, htx),
  })),
}))
const mockFindByCode = jest.fn()
jest.mock('@/infrastructure/db/farm/PrismaHtxProfileRepository', () => ({
  PrismaHtxProfileRepository: jest.fn().mockImplementation(() => ({ findByCode: (code: string) => mockFindByCode(code) })),
}))

// A store with the claim semantics of the primary key (op, htx, subject, day).
const runs = new Set<string>()
const mockCareSession = jest.fn()
const mockCareCodes = jest.fn()
const mockDigest = jest.fn()
const mockFindEvent = jest.fn()
jest.mock('@/infrastructure/db/workflow-core/PostgresWorkflowCoreStore', () => ({
  PostgresWorkflowCoreStore: jest.fn().mockImplementation(() => ({
    claim: async (k: { op: string; htxCode: string; subject: string; day: string }) => {
      const id = JSON.stringify(k)
      if (runs.has(id)) return false
      runs.add(id)
      return true
    },
    release: async (k: unknown) => void runs.delete(JSON.stringify(k)),
    careHtxCodes: () => mockCareCodes(),
    careSession: (htx: string, id: string) => mockCareSession(htx, id),
    findEvent: (id: number) => mockFindEvent(id),
    customerOptedOut: async () => false,
    wasAsked: async () => false,
    dayDigest: (htx: string) => mockDigest(htx),
    demandSignals: async () => ({ products: [], intents: [] }),
  })),
}))
const mockSend = jest.fn()
jest.mock('@/infrastructure/apps/CoreAppNotifier', () => ({
  CoreAppNotifier: jest.fn().mockImplementation(() => ({ send: (...args: unknown[]) => mockSend(...args) })),
}))
jest.mock('@/infrastructure/db/agent/PostgresChatSessionRepository', () => ({ PostgresChatSessionRepository: jest.fn() }))
jest.mock('@/infrastructure/db/telegram/PrismaTelegramRepository', () => ({ PrismaTelegramRepository: jest.fn().mockImplementation(() => ({ enqueue: jest.fn() })) }))

import { POST } from '@/app/api/internal/workflow-core/[appId]/[op]/route'

const SECRET = 'test-gateway-secret'
const SESSION = '11111111-1111-4111-8111-111111111111'
const manifest = { id: 'tea-shop', name: 'Cửa hàng chè', workflows: [{ name: 'care-idle', file: 'x.json', on: 'chat.session.idle', ops: ['care.nudge_staff'] }, { name: 'care-digest', file: 'y.json', ops: ['care.daily_digest'] }] }

function call(op: string, body: unknown, { appId = 'tea-shop', headers = {} as Record<string, string> } = {}) {
  const req = new Request(`http://web/api/internal/workflow-core/${appId}/${op}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'x-dxos-gateway': SECRET, 'content-type': 'application/json', ...headers },
  })
  return POST(req, { params: Promise.resolve({ appId, op }) })
}

beforeEach(() => {
  process.env.DXOS_INTERNAL_GATEWAY_SECRET = SECRET
  jest.clearAllMocks()
  runs.clear()
  mockFindManifest.mockResolvedValue(manifest)
  mockIsEnabledFor.mockResolvedValue(true)
  mockFindByCode.mockImplementation(async (code: string) => ({ id: `htx-${code.toLowerCase()}` }))
  mockCareSession.mockResolvedValue({ id: SESSION, status: 'open', channel: 'telegram', externalUserId: '5', assignedTo: null, lastMessageAt: new Date(), lastRole: 'user' })
  mockFindEvent.mockImplementation(async (id: number) => (id === 41 ? { topic: 'chat.session.idle', htxCode: 'TC', subject: SESSION, payload: { session_id: SESSION } } : null))
  mockCareCodes.mockResolvedValue(['TC', 'XX'])
  mockDigest.mockResolvedValue({ sessions: 3, waiting: 1, lines: ['x'] })
  mockSend.mockResolvedValue({ limited: false, queued: { in_app: 2, telegram: 0 } })
})

describe('POST /api/internal/workflow-core/[appId]/[op]', () => {
  it('refuses a request that did not come through the gateway', async () => {
    const res = await call('care.nudge_staff', { id: 41, htx_code: 'TC', subject: SESSION }, { headers: { 'x-dxos-gateway': 'wrong' } })
    expect(res.status).toBe(403)
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('404 when the app is not installed', async () => {
    mockFindManifest.mockResolvedValue(null)
    expect((await call('care.nudge_staff', { id: 41, htx_code: 'TC', subject: SESSION })).status).toBe(404)
  })

  it.each([
    ['an op the manifest did not declare', 'care.handoff_notify'],
    ['an op outside the fixed list', 'care.delete_everything'],
  ])('403 for %s', async (_name, op) => {
    const res = await call(op, { id: 41, htx_code: 'TC', subject: SESSION })
    expect(res.status).toBe(403)
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('403 for an app that declares no workflows at all', async () => {
    mockFindManifest.mockResolvedValue({ id: 'tea-shop' })
    expect((await call('care.nudge_staff', { id: 41, htx_code: 'TC', subject: SESSION })).status).toBe(403)
  })

  it('403 when the app is not enabled for the cooperative of the body, and 403 when that cooperative does not exist', async () => {
    mockIsEnabledFor.mockResolvedValue(false)
    expect((await call('care.nudge_staff', { id: 41, htx_code: 'TC', subject: SESSION })).status).toBe(403)
    mockIsEnabledFor.mockResolvedValue(true)
    mockFindByCode.mockResolvedValue(null)
    expect((await call('care.nudge_staff', { id: 41, htx_code: 'NOPE', subject: SESSION })).status).toBe(403)
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('400 for a cooperative code that is not a code, and for no code on an op that needs one', async () => {
    expect((await call('care.nudge_staff', { id: 41, htx_code: "TC'; --", subject: SESSION })).status).toBe(400)
    expect((await call('care.nudge_staff', { id: 41, subject: SESSION })).status).toBe(400)
  })

  it('nudge: notifies with the context of the cooperative of the body and answers what happened', async () => {
    const res = await call('care.nudge_staff', { id: 41, htx_code: 'TC', subject: SESSION, topic: 'ignored', payload: { session_id: 'forged' } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: { op: 'care.nudge_staff', results: [{ htxCode: 'TC', status: 'done' }] } })
    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ appId: 'tea-shop', htxCode: 'TC', htxProfileId: 'htx-tc' }), expect.objectContaining({ audience: { roles: ['officer'] }, link: expect.stringMatching(/^\/officer\/conversations\//) }), { scope: 'workflow-core', perHour: 120 })
    expect(mockSend).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ audience: { roles: ['manager'] }, link: expect.stringMatching(/^\/manager\/conversations\//) }), expect.anything())
  })

  it('reads the session in the cooperative of the body only (a session of another cooperative is skipped)', async () => {
    mockCareSession.mockImplementation(async (htx: string) => (htx === 'TC' ? null : { id: SESSION, status: 'open' }))
    const res = await call('care.nudge_staff', { id: 41, htx_code: 'TC', subject: SESSION })
    expect((await res.json()).data.results[0]).toMatchObject({ status: 'skipped' })
    expect(mockCareSession).toHaveBeenCalledWith('TC', SESSION)
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('is idempotent: the same event twice is one notification', async () => {
    await call('care.nudge_staff', { id: 41, htx_code: 'TC', subject: SESSION })
    const second = await call('care.nudge_staff', { id: 41, htx_code: 'TC', subject: SESSION })
    expect((await second.json()).data.results[0].status).toBe('duplicate')
    expect(mockSend).toHaveBeenCalledTimes(2) // one per role, from the first run only
  })

  it('a schedule without a cooperative runs for each cooperative with care on that has the app enabled', async () => {
    mockIsEnabledFor.mockImplementation(async (_app: string, htx: string) => htx === 'TC')
    const res = await call('care.daily_digest', {})
    expect((await res.json()).data.results).toEqual([{ htxCode: 'TC', status: 'done' }])
    expect(mockSend).toHaveBeenCalledTimes(1)
    expect(mockDigest).toHaveBeenCalledWith('TC')
  })

  it('a schedule with a cooperative runs for that one only', async () => {
    const res = await call('care.daily_digest', { htx_code: 'XX' })
    expect((await res.json()).data.results.map((r: { htxCode: string }) => r.htxCode)).toEqual(['XX'])
  })

  it('answers 429 when the care notification budget is used up, so the outbox and n8n can retry', async () => {
    mockSend.mockResolvedValue({ limited: true })
    const res = await call('care.nudge_staff', { id: 41, htx_code: 'TC', subject: SESSION })
    expect(res.status).toBe(429)
    expect((await res.json()).data.results[0]).toEqual({ htxCode: 'TC', status: 'limited', reason: 'rate_limited' })
    expect(runs.size).toBe(0) // the idempotence claim is released
  })

  it('403 EVENT_NOT_FOUND for a forged body: no event id, an id that is not in the outbox, another cooperative\'s code', async () => {
    for (const body of [{ htx_code: 'TC', subject: SESSION }, { id: 999, htx_code: 'TC', subject: SESSION }, { id: 41, htx_code: 'XX', subject: SESSION }]) {
      const res = await call('care.nudge_staff', body)
      expect(res.status).toBe(403)
      expect((await res.json()).error.code).toBe('EVENT_NOT_FOUND')
    }
    expect(mockSend).not.toHaveBeenCalled()
    expect(runs.size).toBe(0)
  })

  it('a schedule goes on past a cooperative that fails, reports it, and answers 200', async () => {
    mockDigest.mockImplementation(async (htx: string) => {
      if (htx === 'TC') throw new Error('db')
      return { sessions: 1, waiting: 0, lines: [] }
    })
    const res = await call('care.daily_digest', {})
    expect(res.status).toBe(200)
    expect((await res.json()).data.results).toEqual([{ htxCode: 'TC', status: 'failed', reason: 'error' }, { htxCode: 'XX', status: 'done' }])
  })

  it('a schedule where every cooperative fails answers 500', async () => {
    mockDigest.mockRejectedValue(new Error('db'))
    expect((await call('care.daily_digest', {})).status).toBe(500)
  })
})
