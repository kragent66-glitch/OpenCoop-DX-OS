/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { InstalledApp } from '@/domain/entities/installed-app'

const mockList = jest.fn()
jest.mock('@/infrastructure/db/repositories/prisma-installed-app-repository', () => ({
  PrismaInstalledAppRepository: jest.fn().mockImplementation(() => ({ list: mockList })),
}))

const mockFetch = jest.fn()
jest.mock('@/lib/apps/app-dashboards', () => ({
  ...jest.requireActual('@/lib/apps/app-dashboards'),
  createCardFetcher: () => (...args: unknown[]) => mockFetch(...args),
}))

import { loadDashboardCards } from '@/lib/apps/dashboard-loader'

const app = (id: string): InstalledApp => ({
  id, name: id, version: '1.0.0', menu: [], publicPrefixes: [], feed: null,
  dashboards: [{ id: 'board', title_vi: 'Bảng', path: '/dashboards/board', roles: ['manager'] }],
} as InstalledApp)

beforeEach(() => {
  mockList.mockReset()
  mockFetch.mockReset().mockResolvedValue([{ label: 'Số', value: '1', status: 'ok' }])
})

describe('loadDashboardCards', () => {
  test('loads the cards of every app the repository lists for the cooperative', async () => {
    mockList.mockResolvedValue([app('shrimp-farm')])
    await expect(loadDashboardCards('manager', 'ST')).resolves.toHaveLength(1)
    expect(mockList).toHaveBeenCalledWith('ST')
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  test('an app the repository leaves out for a cooperative without the pack has its cards never requested', async () => {
    mockList.mockResolvedValue([])
    await expect(loadDashboardCards('manager', 'ST')).resolves.toEqual([])
    expect(mockFetch).not.toHaveBeenCalled()
  })
})
