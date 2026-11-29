/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { GET } from '@/app/api/search/route'

const requireTenant = jest.fn()
const execute = jest.fn()
jest.mock('@/lib/api/tenant', () => ({ requireTenant: () => requireTenant() }))
jest.mock('@/application/search/GlobalSearchUseCase', () => ({ GlobalSearchUseCase: jest.fn(() => ({ execute })) }))

const call = () => GET(new Request('http://localhost/api/search?q=abc'), {})

beforeEach(() => {
  jest.clearAllMocks()
  execute.mockResolvedValue([{ type: 'LOT', id: 'l1', title: 'LOT-1' }])
})

describe('GET /api/search packs', () => {
  test('returns no tea entity for a cooperative without the pack, and does not query', async () => {
    requireTenant.mockResolvedValue({ role: 'manager', htxProfileId: 'h1', enabledPacks: [] })
    expect((await (await call()).json()).data).toEqual([])
    expect(execute).not.toHaveBeenCalled()
  })

  test('returns the results for a cooperative with the pack', async () => {
    requireTenant.mockResolvedValue({ role: 'manager', htxProfileId: 'h1', enabledPacks: ['tea-core'] })
    expect((await (await call()).json()).data).toHaveLength(1)
  })
})
