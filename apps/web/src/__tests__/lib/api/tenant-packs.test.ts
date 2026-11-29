/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { auth } from '@/auth'
import { prisma } from '@/infrastructure/db/prisma.client'
import { requireTenant } from '@/lib/api/tenant'
import { ForbiddenError } from '@/domain/errors'
import { withErrorHandler } from '@/lib/api/withErrorHandler'
import { headers } from 'next/headers'
import { NextResponse } from 'next/server'

jest.mock('@/auth', () => ({ auth: jest.fn() }))
jest.mock('next/headers', () => ({ headers: jest.fn() }))
jest.mock('@/infrastructure/db/prisma.client', () => ({
  prisma: { htxProfile: { findUnique: jest.fn() }, htxMembership: { upsert: jest.fn() } },
}))

const findUnique = prisma.htxProfile.findUnique as jest.Mock
const withPath = (path: string | null) => (headers as jest.Mock).mockReturnValue({ get: () => path })

beforeEach(() => {
  jest.clearAllMocks()
  ;(auth as jest.Mock).mockResolvedValue({ user: { id: 'u1', role: 'manager', roles: ['manager'], htxCode: 'ST' } })
})

describe('requireTenant pack check', () => {
  test('refuses a tea API for a cooperative without the pack, with PACK_NOT_ENABLED', async () => {
    withPath('/api/leaf-tickets')
    findUnique.mockResolvedValue({ id: 'htx-st', name: 'ST', enabled_packs: [] })
    const error = await requireTenant().catch((e) => e)
    expect(error).toBeInstanceOf(ForbiddenError)
    expect(error.code).toBe('PACK_NOT_ENABLED')
  })

  test('answers 403 PACK_NOT_ENABLED through the error handler', async () => {
    withPath('/api/leaf-tickets')
    findUnique.mockResolvedValue({ id: 'htx-st', name: 'ST', enabled_packs: [] })
    const response = await withErrorHandler(async () => {
      await requireTenant()
      return NextResponse.json({})
    })(new Request('http://localhost/api/leaf-tickets'), {})
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe('PACK_NOT_ENABLED')
  })

  test('lets a cooperative with the pack through', async () => {
    withPath('/api/leaf-tickets')
    findUnique.mockResolvedValue({ id: 'htx-tc', name: 'TC', enabled_packs: ['tea-core'] })
    await expect(requireTenant()).resolves.toMatchObject({ htxCode: 'ST', htxProfileId: 'htx-tc' })
  })

  test('does not check without the header', async () => {
    withPath(null)
    findUnique.mockResolvedValue({ id: 'htx-st', name: 'ST', enabled_packs: [] })
    await expect(requireTenant()).resolves.toMatchObject({ htxProfileId: 'htx-st' })
  })

  test('does not check outside a request', async () => {
    ;(headers as jest.Mock).mockImplementation(() => { throw new Error('outside a request scope') })
    findUnique.mockResolvedValue({ id: 'htx-st', name: 'ST', enabled_packs: [] })
    await expect(requireTenant()).resolves.toMatchObject({ htxProfileId: 'htx-st' })
  })

  test('does not check a core path', async () => {
    withPath('/api/notifications')
    findUnique.mockResolvedValue({ id: 'htx-st', name: 'ST', enabled_packs: [] })
    await expect(requireTenant()).resolves.toMatchObject({ htxProfileId: 'htx-st' })
  })

  test('adds no database query: the packs come from the row already loaded', async () => {
    withPath('/api/leaf-tickets')
    findUnique.mockResolvedValue({ id: 'htx-tc', name: 'TC', enabled_packs: ['tea-core'] })
    await requireTenant()
    expect(findUnique).toHaveBeenCalledTimes(1)
  })
})
