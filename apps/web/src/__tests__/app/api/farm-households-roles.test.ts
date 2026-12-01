/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { auth } from '@/auth'
import { headers } from 'next/headers'
import { prisma } from '@/infrastructure/db/prisma.client'
import * as households from '@/app/api/farm/households/route'
import * as household from '@/app/api/farm/households/[id]/route'
import * as teaHouseholdSearch from '@/app/api/households/route'

const repo = {
  create: jest.fn(),
  update: jest.fn(),
  findById: jest.fn(),
}

jest.mock('@/auth', () => ({ auth: jest.fn() }))
jest.mock('next/headers', () => ({ headers: jest.fn() }))
jest.mock('@/lib/auth/core-token', () => ({ getCoreToken: jest.fn().mockResolvedValue('tok') }))
jest.mock('@/infrastructure/db/farm/PrismaHouseholdRepository', () => ({ PrismaHouseholdRepository: jest.fn(() => repo) }))
jest.mock('@/infrastructure/db/prisma.client', () => ({
  prisma: {
    htxProfile: { findUnique: jest.fn(), findFirst: jest.fn() },
    htxMembership: { upsert: jest.fn() },
    household: { findUnique: jest.fn(), findMany: jest.fn() },
  },
}))

const mock = (fn: unknown) => fn as jest.Mock
const profiles: Record<string, { id: string; name: string; enabled_packs: string[] }> = {
  TC: { id: 'htx-tc', name: 'HTX TC', enabled_packs: ['tea-core'] },
  ST: { id: 'htx-st', name: 'HTX ST', enabled_packs: [] },
}

const signIn = (role: string, htxCode = 'TC') => mock(auth).mockResolvedValue({ user: { id: 'u1', role, htxCode } })
const withPath = (path: string | null) => mock(headers).mockReturnValue({ get: () => path })
const json = (method: string, body: unknown) => new Request('http://localhost/api/farm/households', { method, body: JSON.stringify(body) })
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

const coreFetch = jest.fn()
beforeEach(() => {
  jest.clearAllMocks()
  withPath(null)
  mock(prisma.htxProfile.findUnique).mockImplementation(async ({ where }) => {
    const profile = profiles[where.htx_code as string]
    return profile ? { ...profile, htx_code: where.htx_code } : null
  })
  mock(prisma.household.findUnique).mockResolvedValue({ htx_profile_id: 'htx-tc' })
  repo.create.mockResolvedValue({ id: 'h9' })
  repo.update.mockResolvedValue({ id: 'h1' })
  repo.findById.mockResolvedValue({ id: 'h1', phone: '0901', keycloak_user_id: null })
  coreFetch.mockImplementation(async () => new Response(JSON.stringify({ data: { households: [], lots: [] } })))
  global.fetch = coreFetch as unknown as typeof fetch
})

describe('POST /api/farm/households admits officer and manager', () => {
  test.each(['officer', 'manager'])('%s creates a household (201)', async (role) => {
    signIn(role)
    const response = await households.POST(json('POST', { household_code: '0901', owner_name: 'A', phone: '0901' }), {})
    expect(response.status).toBe(201)
    expect(repo.create).toHaveBeenCalledTimes(1)
  })

  test.each(['accountant', 'farmer'])('%s is refused with 403 and creates nothing', async (role) => {
    signIn(role)
    const response = await households.POST(json('POST', { household_code: '0901', owner_name: 'A', phone: '0901' }), {})
    expect(response.status).toBe(403)
    expect(repo.create).not.toHaveBeenCalled()
  })
})

describe('PUT /api/farm/households/[id] admits officer, manager and the farmer of that household', () => {
  test.each(['officer', 'manager'])('%s updates a household (200)', async (role) => {
    signIn(role)
    const response = await household.PUT(json('PUT', { address: 'Thôn 3' }), ctx('h1'))
    expect(response.status).toBe(200)
    expect(repo.update).toHaveBeenCalledWith('h1', { address: 'Thôn 3' })
  })

  test('accountant is refused with 403 and updates nothing', async () => {
    signIn('accountant')
    const response = await household.PUT(json('PUT', { address: 'Thôn 3' }), ctx('h1'))
    expect(response.status).toBe(403)
    expect(repo.update).not.toHaveBeenCalled()
  })
})

describe('the shared household page works for a cooperative without tea-core (ST)', () => {
  test('manager creates a household', async () => {
    withPath('/api/farm/households')
    signIn('manager', 'ST')
    const response = await households.POST(json('POST', { household_code: '0901', owner_name: 'A', phone: '0901' }), {})
    expect(response.status).toBe(201)
  })

  test('manager reads the list through the core', async () => {
    withPath('/api/farm/households')
    signIn('manager', 'ST')
    expect((await households.GET(new Request('http://localhost/api/farm/households'), {})).status).toBe(200)
  })

  test('the tea household search stays refused with PACK_NOT_ENABLED', async () => {
    withPath('/api/households')
    signIn('officer', 'ST')
    const response = await teaHouseholdSearch.GET(new Request('http://localhost/api/households?q=tam'), {})
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe('PACK_NOT_ENABLED')
  })
})
