/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

const mockFindManifest = jest.fn()
const mockIsEnabledFor = jest.fn()
jest.mock('@/infrastructure/db/repositories/prisma-installed-app-repository', () => ({
  PrismaInstalledAppRepository: jest.fn().mockImplementation(() => ({
    findManifest: (id: string) => mockFindManifest(id),
    isEnabledFor: (id: string, htx: string) => mockIsEnabledFor(id, htx),
  })),
}))
const mockQuery = jest.fn()
jest.mock('@/infrastructure/db/outbox/find-outbox-row', () => ({ findOutboxRow: async (id: string) => ((await mockQuery(id)) as unknown[])[0] ?? null }))
const mockEvent = jest.fn()
jest.mock('@/application/agent/app-actions/apps-actor-client', () => ({
  AppsActorClient: jest.fn().mockImplementation(() => ({ event: (call: unknown) => mockEvent(call) })),
}))

import { POST } from '@/app/api/internal/app-events/[appId]/[name]/route'

const SECRET = 'outbox-secret'
const manifest = { events: { receive: [{ name: 'ledger', on: ['intake.*', 'loan.repaid'], path: '/internal/events/ledger' }] } }
const row = { id: '7', occurred_at: '2026-12-02T01:00:00.000Z', htx_code: 'TC', topic: 'intake.confirmed', subject: 'ticket:1:confirmed', payload: { ticket_id: 1 } }

function call(body: unknown = { id: 7 }, headers: Record<string, string> = { 'x-dxos-outbox-secret': SECRET }, appId = 'coop-ledger', name = 'ledger') {
  const req = new Request(`http://web/api/internal/app-events/${appId}/${name}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } })
  return POST(req, { params: Promise.resolve({ appId, name }) })
}

beforeEach(() => {
  process.env.DXOS_OUTBOX_SECRET = SECRET
  jest.clearAllMocks()
  mockFindManifest.mockResolvedValue(manifest)
  mockIsEnabledFor.mockResolvedValue(true)
  mockQuery.mockResolvedValue([row])
  mockEvent.mockResolvedValue(200)
})

describe('POST /api/internal/app-events/[appId]/[name]', () => {
  it('delivers: the app gets the canonical row and the web answers delivered', async () => {
    const res = await call()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ delivered: true })
    expect(mockEvent).toHaveBeenCalledWith({
      appId: 'coop-ledger',
      path: '/internal/events/ledger',
      row: { id: '7', occurred_at: '2026-12-02T01:00:00.000Z', htx_code: 'TC', topic: 'intake.confirmed', subject: 'ticket:1:confirmed', payload: { ticket_id: 1 } },
    })
  })

  it.each([
    ['no secret', {}],
    ['a wrong secret', { 'x-dxos-outbox-secret': 'nope' }],
  ])('401 with %s and nothing is read or called', async (_label, headers) => {
    expect((await call({ id: 7 }, headers)).status).toBe(401)
    expect(mockQuery).not.toHaveBeenCalled()
    expect(mockEvent).not.toHaveBeenCalled()
  })

  it('refuses everything when the secret is not configured, even an empty header', async () => {
    process.env.DXOS_OUTBOX_SECRET = ''
    expect((await call({ id: 7 }, { 'x-dxos-outbox-secret': '' })).status).toBe(401)
    expect(mockEvent).not.toHaveBeenCalled()
  })

  it('a right secret with a made-up id is skipped and no app is called', async () => {
    mockQuery.mockResolvedValue([])
    const res = await call({ id: 999 })
    expect(await res.json()).toEqual({ skipped: true, reason: 'no_event' })
    expect(mockEvent).not.toHaveBeenCalled()
  })

  it('a topic the receiver did not subscribe to is skipped (a forged name cannot widen it)', async () => {
    mockQuery.mockResolvedValue([{ ...row, topic: 'settlement.issued' }])
    expect(await (await call()).json()).toEqual({ skipped: true, reason: 'topic_not_subscribed' })
    expect(mockEvent).not.toHaveBeenCalled()
  })

  it('a receiver name the app never declared is skipped', async () => {
    expect(await (await call({ id: 7 }, undefined, 'coop-ledger', 'other')).json()).toEqual({ skipped: true, reason: 'not_declared' })
    expect(mockEvent).not.toHaveBeenCalled()
  })

  it('an event without htx_code is never delivered', async () => {
    mockQuery.mockResolvedValue([{ ...row, htx_code: null }])
    expect(await (await call()).json()).toEqual({ skipped: true, reason: 'no_htx' })
    expect(mockEvent).not.toHaveBeenCalled()
  })

  it('an app not enabled for the event cooperative is skipped, and the check uses the row htx, not the request', async () => {
    mockIsEnabledFor.mockResolvedValue(false)
    expect(await (await call({ id: 7, htx_code: 'OTHER' })).json()).toEqual({ skipped: true, reason: 'app_not_enabled' })
    expect(mockIsEnabledFor).toHaveBeenCalledWith('coop-ledger', 'TC')
    expect(mockEvent).not.toHaveBeenCalled()
  })

  it('an app that is not installed is skipped', async () => {
    mockFindManifest.mockResolvedValue(null)
    expect((await (await call()).json()).skipped).toBe(true)
  })

  it.each([[500], [502], [408], [429]])('the app answering %i is transient: 503', async (status) => {
    mockEvent.mockResolvedValue(status)
    expect((await call()).status).toBe(503)
  })

  it.each([[400], [404], [409], [422]])('the app answering %i is permanent: 422', async (status) => {
    mockEvent.mockResolvedValue(status)
    expect((await call()).status).toBe(422)
  })

  it('a transport failure is transient: 503', async () => {
    mockEvent.mockRejectedValue(new Error('ECONNREFUSED'))
    expect((await call()).status).toBe(503)
  })

  it('an id above 2^31 is read as a bigint string and sent on unchanged, whether it arrives as a string or a number', async () => {
    mockQuery.mockResolvedValue([{ ...row, id: '3000000000' }])
    expect((await call({ id: '3000000000' })).status).toBe(200)
    expect((await call({ id: 3000000000 })).status).toBe(200)
    expect(mockQuery.mock.calls[0]).toEqual(['3000000000'])
    expect(mockEvent.mock.calls[0][0].row.id).toBe('3000000000')
    expect(mockEvent.mock.calls[1][0].row.id).toBe('3000000000')
  })

  it.each([[''], ['-1'], ['1.5'], ['12345678901234567890'], ['1; DROP']])('the id %j is refused before any lookup', async (id) => {
    expect((await call({ id })).status).toBe(422)
    expect(mockQuery).not.toHaveBeenCalled()
  })

  it('intake.* does not match intakex.y: the dot is part of the prefix', async () => {
    mockQuery.mockResolvedValue([{ ...row, topic: 'intakex.y' }])
    expect(await (await call()).json()).toEqual({ skipped: true, reason: 'topic_not_subscribed' })
  })

  it('an id above the bigint range is 422 without a lookup; a Postgres class 22 error is 422, other errors stay 500', async () => {
    expect((await call({ id: '9223372036854775808' })).status).toBe(422)
    expect(mockQuery).not.toHaveBeenCalled()
    expect((await call({ id: '9223372036854775807' })).status).toBe(200)
    mockQuery.mockRejectedValueOnce(Object.assign(new Error('bad'), { meta: { code: '22003' } }))
    expect((await call()).status).toBe(422)
    mockQuery.mockRejectedValueOnce(new Error('connection lost'))
    expect((await call()).status).toBe(500)
  })

  it('a body over 16 KB is 422, by content-length or by what is read', async () => {
    expect((await call({ id: 7, pad: 'x'.repeat(17_000) })).status).toBe(422)
    const req = new Request('http://web/x', { method: 'POST', body: JSON.stringify({ id: 7, pad: 'x'.repeat(17_000) }), headers: { 'x-dxos-outbox-secret': SECRET } })
    req.headers.delete('content-length')
    const res = await POST(req, { params: Promise.resolve({ appId: 'coop-ledger', name: 'ledger' }) })
    expect(res.status).toBe(422)
    expect(mockQuery).not.toHaveBeenCalled()
  })

  it('a bad body or a bad name is 422 without any lookup', async () => {
    expect((await call({ id: 'x' })).status).toBe(422)
    expect((await call({ id: 7 }, undefined, 'coop-ledger', 'Bad_Name')).status).toBe(422)
    expect(mockQuery).not.toHaveBeenCalled()
  })
})
