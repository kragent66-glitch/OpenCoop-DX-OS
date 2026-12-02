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
const mockVerify = jest.fn()
jest.mock('@/infrastructure/auth/agent-token-verifier', () => ({
  HTX_CODE_RE: /^[A-Z0-9_-]{1,20}$/,
  KeycloakUserTokenVerifier: jest.fn().mockImplementation(() => ({ verify: (token: string) => mockVerify(token) })),
}))
jest.mock('@/infrastructure/db/farm/PrismaHtxProfileRepository', () => ({
  PrismaHtxProfileRepository: jest.fn().mockImplementation(() => ({ findByCode: async (code: string) => ({ id: `htx-${code}` }) })),
}))
const mockRead = jest.fn()
jest.mock('@/application/agent/app-actions/apps-actor-client', () => ({
  AppsActorClient: jest.fn().mockImplementation(() => ({ read: (call: unknown) => mockRead(call) })),
}))

import { GET } from '@/app/api/internal/app-core/[appId]/reads/[provider]/[name]/route'

const SECRET = 'gw-secret'
const manifests: Record<string, unknown> = {
  'coop-ledger': { reads: { use: [{ app: 'dragon-fruit', name: 'ticket-amount' }] } },
  'dragon-fruit': { reads: { provide: [{ name: 'ticket-amount', path: '/internal/reads/ticket-amount' }] } },
  'no-reads': {},
}

function call(opts: { appId?: string; provider?: string; name?: string; query?: string; htx?: string | null } = {}) {
  const { appId = 'coop-ledger', provider = 'dragon-fruit', name = 'ticket-amount', query = '?ticket_id=5', htx = 'TC' } = opts
  const headers: Record<string, string> = { 'x-dxos-gateway': SECRET }
  if (htx) headers['x-dxos-htx'] = htx
  const req = new Request(`http://web/api/internal/app-core/${appId}/reads/${provider}/${name}${query}`, { headers })
  return GET(req, { params: Promise.resolve({ appId, provider, name }) })
}

beforeEach(() => {
  process.env.DXOS_INTERNAL_GATEWAY_SECRET = SECRET
  jest.clearAllMocks()
  mockFindManifest.mockImplementation(async (id: string) => manifests[id] ?? null)
  mockIsEnabledFor.mockResolvedValue(true)
  mockRead.mockResolvedValue({ status: 200, body: { amount_vnd: 1000 } })
})

describe('GET /reads/[provider]/[name]', () => {
  it('relays to the provider for the caller cooperative and returns its JSON', async () => {
    const res = await call()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ amount_vnd: 1000 })
    expect(mockRead).toHaveBeenCalledWith({ appId: 'dragon-fruit', path: '/internal/reads/ticket-amount', query: 'ticket_id=5', htxCode: 'TC' })
    expect(mockIsEnabledFor).toHaveBeenCalledWith('dragon-fruit', 'TC')
  })

  it('the cooperative comes from X-Dxos-Htx, never from the query', async () => {
    await call({ query: '?ticket_id=5&htx_code=OTHER', htx: 'TC' })
    expect(mockRead.mock.calls[0][0].htxCode).toBe('TC')
  })

  it('403 when the consumer did not declare use of that pair', async () => {
    expect((await call({ name: 'lighting-cost' })).status).toBe(403)
    expect((await call({ appId: 'no-reads' })).status).toBe(403)
    expect(mockRead).not.toHaveBeenCalled()
  })

  it('403 when the provider did not declare provide, or is not installed', async () => {
    mockFindManifest.mockImplementation(async (id: string) => (id === 'dragon-fruit' ? {} : manifests[id] ?? null))
    expect((await call()).status).toBe(403)
    mockFindManifest.mockImplementation(async (id: string) => (id === 'dragon-fruit' ? null : manifests[id] ?? null))
    expect((await call()).status).toBe(403)
    expect(mockRead).not.toHaveBeenCalled()
  })

  it('403 when the provider is not enabled for the cooperative', async () => {
    mockIsEnabledFor.mockImplementation(async (id: string) => id !== 'dragon-fruit')
    expect((await call()).status).toBe(403)
    expect(mockRead).not.toHaveBeenCalled()
  })

  it('drops htx_code and htx in any case from the query and sends the exact rest', async () => {
    await call({ query: '?ticket_id=5&HTX_CODE=OTHER&Htx=X&htx_code=Y&note=a%20b' })
    expect(mockRead.mock.calls[0][0].query).toBe('ticket_id=5&note=a+b')
  })

  it('a user token is refused: the cooperative comes from X-Dxos-Htx only', async () => {
    mockVerify.mockResolvedValue({ sub: 'u1', htxCode: 'TC' })
    const req = new Request('http://web/x?ticket_id=5', { headers: { 'x-dxos-gateway': SECRET, authorization: 'Bearer abc', 'x-dxos-htx': 'TC' } })
    const res = await GET(req, { params: Promise.resolve({ appId: 'coop-ledger', provider: 'dragon-fruit', name: 'ticket-amount' }) })
    expect(res.status).toBe(403)
    expect(mockRead).not.toHaveBeenCalled()
  })

  it('403 when the consumer itself is not enabled for the cooperative', async () => {
    mockIsEnabledFor.mockImplementation(async (id: string) => id !== 'coop-ledger')
    expect((await call()).status).toBe(403)
    expect(mockRead).not.toHaveBeenCalled()
  })

  it.each([[401], [403]])('a provider %i is 502, so it is not read as the consumer own refusal', async (status) => {
    mockRead.mockResolvedValue({ status, body: { error: 'x' } })
    expect((await call()).status).toBe(502)
  })

  it('passes the provider status and body through', async () => {
    mockRead.mockResolvedValue({ status: 404, body: { error: 'not found' } })
    const res = await call()
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not found' })
  })

  it('502 when the provider times out, answers too much or answers badly', async () => {
    mockRead.mockRejectedValue(new Error('timeout'))
    expect((await call()).status).toBe(502)
  })

  it('429 after 600 calls a minute for one pair and cooperative, while another cooperative is not affected', async () => {
    for (let i = 0; i < 600; i++) expect((await call({ htx: 'RL' })).status).toBe(200)
    expect((await call({ htx: 'RL' })).status).toBe(429)
    expect((await call({ htx: 'RM' })).status).toBe(200)
  })

  it('without the gateway secret nothing runs', async () => {
    const req = new Request('http://web/x', { headers: { 'x-dxos-htx': 'TC' } })
    const res = await GET(req, { params: Promise.resolve({ appId: 'coop-ledger', provider: 'dragon-fruit', name: 'ticket-amount' }) })
    expect(res.status).toBe(403)
    expect(mockRead).not.toHaveBeenCalled()
  })
})
