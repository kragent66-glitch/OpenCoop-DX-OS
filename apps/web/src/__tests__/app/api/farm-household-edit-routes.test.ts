/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { auth } from '@/auth'
import { headers } from 'next/headers'
import { prisma } from '@/infrastructure/db/prisma.client'
import * as household from '@/app/api/farm/households/[id]/route'

const repo = { findById: jest.fn(), update: jest.fn() }

jest.mock('@/auth', () => ({ auth: jest.fn() }))
jest.mock('next/headers', () => ({ headers: jest.fn() }))
jest.mock('@/lib/auth/core-token', () => ({ getCoreToken: jest.fn().mockResolvedValue('tok') }))
jest.mock('@/infrastructure/db/farm/PrismaHouseholdRepository', () => ({ PrismaHouseholdRepository: jest.fn(() => repo) }))
jest.mock('@/infrastructure/db/farm/PrismaHtxProfileRepository', () => ({
  PrismaHtxProfileRepository: jest.fn(() => ({
    findByCode: async (code: string) => (code === 'ST'
      ? { id: 'htx-st', name: 'HTX ST', enabledPacks: [] }
      : { id: 'htx-tc', name: 'HTX TC', enabledPacks: ['tea-core'] }),
  })),
}))
jest.mock('@/infrastructure/db/auth/PrismaMembershipRepository', () => ({ PrismaMembershipRepository: jest.fn(() => ({ sync: jest.fn() })) }))
jest.mock('@/infrastructure/db/prisma.client', () => ({
  prisma: { household: { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() } },
}))

const mock = (fn: unknown) => fn as jest.Mock
const linked = { id: 'h1', phone: '0900000001', address: 'Xã A', keycloak_user_id: 'kc-1' }
const unlinked = { id: 'h1', phone: '0900000001', address: 'Xã A', keycloak_user_id: null }

const signIn = (user: Record<string, unknown>) => mock(auth).mockResolvedValue({ user: { id: 'u1', ...user } })
const put = (body: unknown) => new Request('http://localhost/api/farm/households/h1', { method: 'PUT', body: JSON.stringify(body) })
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

beforeEach(() => {
  jest.clearAllMocks()
  mock(headers).mockReturnValue({ get: () => null })
  mock(prisma.household.findUnique).mockResolvedValue({ htx_profile_id: 'htx-tc' })
  repo.findById.mockResolvedValue(unlinked)
  repo.update.mockResolvedValue({ id: 'h1' })
})

describe('PUT /api/farm/households/[id] phone lock (route)', () => {
  test('a linked household refuses a new phone with 409 HOUSEHOLD_PHONE_LOCKED and changes nothing', async () => {
    signIn({ role: 'manager', htxCode: 'TC' })
    repo.findById.mockResolvedValue(linked)
    const response = await household.PUT(put({ phone: '0900000099' }), ctx('h1'))
    expect(response.status).toBe(409)
    expect((await response.json()).error.code).toBe('HOUSEHOLD_PHONE_LOCKED')
    expect(repo.update).not.toHaveBeenCalled()
  })

  test('a linked household keeps its phone and may change the address (200)', async () => {
    signIn({ role: 'manager', htxCode: 'TC' })
    repo.findById.mockResolvedValue(linked)
    const response = await household.PUT(put({ phone: '0900000001', address: 'Xã mới' }), ctx('h1'))
    expect(response.status).toBe(200)
    expect(repo.update).toHaveBeenCalledWith('h1', { phone: '0900000001', address: 'Xã mới' })
  })
})

describe('PUT /api/farm/households/[id] for a farmer', () => {
  test('a farmer edits their own household (200)', async () => {
    signIn({ role: 'farmer', htxCode: 'TC', household_id: 'h1' })
    const response = await household.PUT(put({ address: 'Thôn 3' }), ctx('h1'))
    expect(response.status).toBe(200)
    expect(repo.update).toHaveBeenCalledWith('h1', { address: 'Thôn 3' })
  })

  test('a farmer cannot edit another household (403, nothing changed)', async () => {
    signIn({ role: 'farmer', htxCode: 'TC', household_id: 'h2' })
    const response = await household.PUT(put({ address: 'Thôn 3' }), ctx('h1'))
    expect(response.status).toBe(403)
    expect(repo.update).not.toHaveBeenCalled()
  })
})

describe('PUT /api/farm/households/[id] for a cooperative without tea-core', () => {
  test('an ST manager edits a household of their own cooperative (200) on the core path', async () => {
    mock(headers).mockReturnValue({ get: () => '/api/farm/households/h1' })
    mock(prisma.household.findUnique).mockResolvedValue({ htx_profile_id: 'htx-st' })
    signIn({ role: 'manager', htxCode: 'ST' })
    const response = await household.PUT(put({ address: 'Xã E2E' }), ctx('h1'))
    expect(response.status).toBe(200)
    expect(repo.update).toHaveBeenCalledWith('h1', { address: 'Xã E2E' })
  })
})

describe('PUT /api/farm/households/[id] across cooperatives', () => {
  test('a household of another cooperative is 404 and nothing is written', async () => {
    mock(headers).mockReturnValue({ get: () => '/api/farm/households/h1' })
    mock(prisma.household.findUnique).mockResolvedValue({ htx_profile_id: 'htx-tc' })
    signIn({ role: 'manager', htxCode: 'ST' })
    const response = await household.PUT(put({ address: 'Xã lạ' }), ctx('h1'))
    expect(response.status).toBe(404)
    expect(repo.update).not.toHaveBeenCalled()
    expect(prisma.household.update).not.toHaveBeenCalled()
    expect(prisma.household.updateMany).not.toHaveBeenCalled()
  })
})
