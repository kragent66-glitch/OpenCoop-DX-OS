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
jest.mock('@/infrastructure/auth/agent-token-verifier', () => ({
  HTX_CODE_RE: /^[A-Z0-9_-]{1,20}$/,
  KeycloakUserTokenVerifier: jest.fn().mockImplementation(() => ({ verify: jest.fn() })),
}))
jest.mock('@/infrastructure/db/farm/PrismaHtxProfileRepository', () => ({
  PrismaHtxProfileRepository: jest.fn().mockImplementation(() => ({ findByCode: async (code: string) => ({ id: `htx-${code}` }) })),
}))
const mockLink = jest.fn()
jest.mock('@/application/care/entry-link', () => ({ careEntryLink: (htx: string) => mockLink(htx) }))

import { GET } from '@/app/api/internal/app-core/[appId]/care-link/route'

const SECRET = 'test-gateway-secret'
const call = (headers: Record<string, string> = { 'x-dxos-htx': 'TC' }) =>
  GET(new Request('http://web/api/internal/app-core/tea-shop/care-link', { headers: { 'x-dxos-gateway': SECRET, ...headers } }), { params: Promise.resolve({ appId: 'tea-shop' }) })

beforeEach(() => {
  process.env.DXOS_INTERNAL_GATEWAY_SECRET = SECRET
  jest.clearAllMocks()
  mockFindManifest.mockResolvedValue({ id: 'tea-shop', requires: { core: '>=1.36.0', services: ['events'] } })
  mockIsEnabledFor.mockResolvedValue(true)
})

describe('GET /api/internal/app-core/[appId]/care-link', () => {
  it('is 403 for a cooperative the app is not enabled for, and never reads the care switch or the bot name', async () => {
    mockIsEnabledFor.mockResolvedValue(false)
    const res = await call()
    expect(res.status).toBe(403)
    expect(mockLink).not.toHaveBeenCalled()
    expect(await res.text()).not.toContain('t.me')
  })

  it('answers the Telegram link of the cooperative of the context, or null when care is off', async () => {
    mockLink.mockResolvedValueOnce('https://t.me/Bot?start=shop_TC').mockResolvedValueOnce(null)
    expect(await (await call()).json()).toEqual({ url: 'https://t.me/Bot?start=shop_TC' })
    expect(mockLink).toHaveBeenCalledWith('TC')
    expect(await (await call()).json()).toEqual({ url: null })
  })

  it('refuses an app that did not declare the events service, and a call with no cooperative', async () => {
    mockFindManifest.mockResolvedValue({ id: 'tea-shop', requires: { core: '>=1.36.0', services: ['audit'] } })
    expect((await call()).status).toBe(403)
    mockFindManifest.mockResolvedValue({ id: 'tea-shop', requires: { core: '>=1.36.0', services: ['events'] } })
    expect((await call({})).status).toBe(400)
  })
})
