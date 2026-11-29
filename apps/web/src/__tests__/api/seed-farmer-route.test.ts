/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { auth } from '@/auth'
import { prisma } from '@/infrastructure/db/prisma.client'
import * as route from '@/app/api/seed-farmer/route'

jest.mock('@/auth', () => ({ auth: jest.fn() }))
jest.mock('@/infrastructure/db/prisma.client', () => ({ prisma: { household: { findFirst: jest.fn(), create: jest.fn() } } }))

const env = process.env as Record<string, string | undefined>
const original = env.NODE_ENV
afterEach(() => { env.NODE_ENV = original; jest.clearAllMocks() })

describe('GET /api/seed-farmer', () => {
  it('does not exist in production, even for a signed-in user, and writes nothing', async () => {
    env.NODE_ENV = 'production'
    ;(auth as jest.Mock).mockResolvedValue({ user: { id: 'u1', name: 'X' } })
    const res = await route.GET()
    expect(res.status).toBe(404)
    expect(auth).not.toHaveBeenCalled()
    expect(prisma.household.create).not.toHaveBeenCalled()
  })

  it('still asks for a session outside production', async () => {
    env.NODE_ENV = 'development'
    ;(auth as jest.Mock).mockResolvedValue(null)
    expect((await route.GET()).status).toBe(401)
  })
})
