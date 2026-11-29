/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { auth } from '@/auth'
import { PUT } from '@/app/api/platform/htx/[code]/packs/route'
import { NotFoundError } from '@/domain/errors'

const setPacks = jest.fn()

jest.mock('@/auth', () => ({ auth: jest.fn() }))
jest.mock('@/infrastructure/db/prisma.client', () => ({ prisma: {} }))
jest.mock('@/infrastructure/db/repositories/PrismaHtxProfileRepository', () => ({
  PrismaHtxProfileRepository: jest.fn(() => ({ setPacks })),
}))

const signIn = (role: string | null) =>
  (auth as jest.Mock).mockResolvedValue(role && { user: { id: 'u-1', role, roles: [role], htxCode: role === 'platform_admin' ? null : 'TC' } })
const put = (body: unknown, code = 'TC') =>
  PUT(new Request('http://web/x', { method: 'PUT', body: JSON.stringify(body) }), { params: { code } })

beforeEach(() => {
  jest.clearAllMocks()
  signIn('platform_admin')
  setPacks.mockImplementation(async (_code: string, packs: string[]) => packs)
})

describe('PUT /api/platform/htx/[code]/packs', () => {
  test('the platform admin switches tea-core on', async () => {
    const response = await put({ packs: ['tea-core'] })
    expect(response.status).toBe(200)
    expect(setPacks).toHaveBeenCalledWith('TC', ['tea-core'], 'user:u-1')
    expect((await response.json()).data).toEqual({ htx_code: 'TC', packs: ['tea-core'] })
  })

  test('an empty list switches every pack off', async () => {
    const response = await put({ packs: [] })
    expect(response.status).toBe(200)
    expect(setPacks).toHaveBeenCalledWith('TC', [], 'user:u-1')
  })

  test('a pack outside the catalogue is 400 and names the pack', async () => {
    const response = await put({ packs: ['shrimp'] })
    expect(response.status).toBe(400)
    expect(JSON.stringify(await response.json())).toContain('shrimp')
    expect(setPacks).not.toHaveBeenCalled()
  })

  test('a repeated pack is 400', async () => {
    const response = await put({ packs: ['tea-core', 'tea-core'] })
    expect(response.status).toBe(400)
    expect(setPacks).not.toHaveBeenCalled()
  })

  test('a body that is not an object is 400', async () => {
    expect((await put('tea-core')).status).toBe(400)
    expect((await put(null)).status).toBe(400)
    expect((await put(['tea-core'])).status).toBe(400)
    expect(setPacks).not.toHaveBeenCalled()
  })

  test('packs that is not a list is 400', async () => {
    expect((await put({ packs: 'tea-core' })).status).toBe(400)
  })

  test('a manager is 403 and nothing changes', async () => {
    signIn('manager')
    expect((await put({ packs: ['tea-core'] })).status).toBe(403)
    expect(setPacks).not.toHaveBeenCalled()
  })

  test('no session is 401', async () => {
    signIn(null)
    expect((await put({ packs: ['tea-core'] })).status).toBe(401)
  })

  test('an unknown cooperative is 404', async () => {
    setPacks.mockRejectedValue(new NotFoundError('Không tìm thấy HTX'))
    expect((await put({ packs: ['tea-core'] }, 'ZZ')).status).toBe(404)
  })
})
