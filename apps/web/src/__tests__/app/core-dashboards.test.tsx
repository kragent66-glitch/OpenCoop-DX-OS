// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { auth } from '@/auth'
import { requireTenant } from '@/lib/api/tenant'
import { prisma } from '@/infrastructure/db/prisma.client'
import { GetHtxProfileUseCase } from '@/application/useCases/GetHtxProfileUseCase'
import { loadDirectorBoard } from '@/lib/board/director-board-data'
import { loadOverview } from '@/app/officer/dashboard/overview-query'
import { loadDashboardCards } from '@/lib/apps/dashboard-loader'
import type { DirectorBoard } from '@/domain/board/views'
import type { AppCard } from '@/lib/apps/app-dashboards'
import ManagerDashboard from '@/app/manager/dashboard/page'
import OfficerDashboard from '@/app/officer/dashboard/page'
import FarmerDashboard from '@/app/farmer/dashboard/page'
import AccountantDashboard from '@/app/accountant/dashboard/page'

jest.mock('next/navigation', () => ({ redirect: jest.fn(() => { throw new Error('redirect') }), useRouter: () => ({ refresh: jest.fn() }) }))
jest.mock('@/auth', () => ({ auth: jest.fn() }))
jest.mock('@/lib/api/tenant', () => ({ requireTenant: jest.fn() }))
jest.mock('@/infrastructure/db/prisma.client', () => ({
  prisma: {
    htxProfile: { findUnique: jest.fn() },
    household: { findFirst: jest.fn() },
    journalEntry: { findMany: jest.fn(), count: jest.fn() },
    journalActivity: { findMany: jest.fn() },
    weatherCache: { findFirst: jest.fn() },
    parcelCropCycle: { findMany: jest.fn() },
  },
}))
jest.mock('@/infrastructure/db/repositories/PrismaHtxProfileRepository', () => ({ PrismaHtxProfileRepository: jest.fn() }))
jest.mock('@/application/useCases/GetHtxProfileUseCase', () => ({ GetHtxProfileUseCase: jest.fn() }))
jest.mock('@/infrastructure/db/repositories/prisma-installed-app-repository', () => ({
  PrismaInstalledAppRepository: jest.fn().mockImplementation(() => ({ isEnabledFor: async () => false })),
}))
jest.mock('@/lib/board/director-board-data', () => ({ loadDirectorBoard: jest.fn() }))
jest.mock('@/lib/board/hpdi-data', () => ({ loadHpdiMaturity: jest.fn().mockResolvedValue(null) }))
jest.mock('@/app/officer/dashboard/overview-query', () => ({ loadOverview: jest.fn() }))
jest.mock('@/lib/apps/dashboard-loader', () => ({ loadDashboardCards: jest.fn() }))
jest.mock('@/components/features/dashboard/NoticesAndWeather', () => ({
  NoticesAndWeather: ({ role }: { role?: string }) => <p>notices and weather for {role ?? 'manager'}</p>,
  RainAlert: () => null,
}))
jest.mock('@/components/features/dashboard/PendingJournals', () => ({ PendingJournals: () => null }))
jest.mock('@/components/features/farmer-web/WeatherHero', () => ({ WeatherHero: ({ title }: { title: string }) => <h1>{title}</h1> }))
jest.mock('@/components/features/weighing/LeafPriceCard', () => ({ LeafPriceCard: () => <p>leaf prices</p> }))

const TEA = ['tea-core']
const cards: AppCard[] = [{ appId: 'shrimp-farm', appName: 'Nuôi tôm', label: 'Ao đang nuôi', value: '12', unit: 'ao', status: 'warn', href: '/manager/apps/shrimp-farm/ponds' }]
const board: DirectorBoard = {
  today: '2026-11-30',
  leaf: { net_kg: 95, amount_vnd: '1235000', tickets: 1, yesterday_net_kg: 0 },
  prices: { published: false, grades: [] },
  payable: { unpaid_lines_vnd: '0', unsettled_leaf_vnd: '1235000', unsettled_advances_vnd: '0', total_vnd: '1235000' },
  dry_stock: null,
  receivables: null,
  alerts: [],
}
const overview = { total: 0, page: 1, pageCount: 1, entries: [], pendingEntries: [], households: [], diseases: [], pendingDiseases: [], cycles: [], activities: [], monthlyEntries: [], approvedEntries: [], htx: { name: 'HTX chè', address: 'Vùng chè' } }
const db = prisma as unknown as Record<string, Record<string, jest.Mock>>
const profileOf = (enabledPacks: string[]) => ({ id: 'p1', name: 'HTX Tôm Sú', season_label: null, enabledPacks })
const seedProfile = (enabledPacks: string[]) =>
  (GetHtxProfileUseCase as jest.Mock).mockImplementation(() => ({ execute: jest.fn().mockResolvedValue(profileOf(enabledPacks)) }))
const noTeaQueries = () => {
  expect(loadDirectorBoard).not.toHaveBeenCalled()
  expect(loadOverview).not.toHaveBeenCalled()
  expect(db.household.findFirst).not.toHaveBeenCalled()
  expect(db.journalEntry.findMany).not.toHaveBeenCalled()
}

beforeEach(() => {
  jest.clearAllMocks()
  ;(loadDirectorBoard as jest.Mock).mockResolvedValue(board)
  ;(loadOverview as jest.Mock).mockResolvedValue(overview)
  ;(loadDashboardCards as jest.Mock).mockResolvedValue([])
  db.journalEntry.findMany.mockResolvedValue([])
  db.journalEntry.count.mockResolvedValue(0)
  db.journalActivity.findMany.mockResolvedValue([])
  db.parcelCropCycle.findMany.mockResolvedValue([])
  db.weatherCache.findFirst.mockResolvedValue(null)
  db.household.findFirst.mockResolvedValue({ id: 'hh1', parcels: [] })
  db.htxProfile.findUnique.mockResolvedValue({ name: 'HTX Tôm Sú', address: 'Cà Mau' })
})

type Case = { role: 'manager' | 'officer' | 'farmer' | 'accountant'; page: () => Promise<JSX.Element>; tenantPacks: (packs: string[]) => void; teaText: RegExp }
const user = (role: string) => ({ user: { id: 'u1', role, name: 'Lan', htxCode: 'ST' } })
const tenant = (role: string) => (packs: string[]) =>
  (requireTenant as jest.Mock).mockResolvedValue({ userId: 'u1', role, htxCode: 'ST', htxProfileId: 'p1', enabledPacks: packs })
const cases: Case[] = [
  { role: 'manager', page: () => ManagerDashboard(), tenantPacks: p => { tenant('manager')(p); seedProfile(p) }, teaText: /Giá chè thế giới/ },
  { role: 'officer', page: () => OfficerDashboard({}), tenantPacks: tenant('officer'), teaText: /Bản đồ vùng chè/ },
  { role: 'farmer', page: () => FarmerDashboard(), tenantPacks: tenant('farmer'), teaText: /Tình trạng thửa đất/ },
  { role: 'accountant', page: () => AccountantDashboard(), tenantPacks: p => seedProfile(p), teaText: /Búp thu hôm nay/ },
]

test('the farmer page asks for the cards before its own queries', async () => {
  ;(auth as jest.Mock).mockResolvedValue(user('farmer'))
  tenant('farmer')(TEA)
  await FarmerDashboard()
  expect((loadDashboardCards as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(db.household.findFirst.mock.invocationCallOrder[0])
})

describe.each(cases)('$role dashboard', ({ role, page, tenantPacks, teaText }) => {
  beforeEach(() => (auth as jest.Mock).mockResolvedValue(user(role)))

  test('a cooperative without tea-core gets the neutral dashboard and no tea query', async () => {
    tenantPacks([])
    ;(loadDashboardCards as jest.Mock).mockResolvedValue(cards)
    const { container } = render(await page())
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Chào buổi (sáng|chiều|tối), Lan$/)
    expect(screen.getByText('HTX Tôm Sú')).toBeInTheDocument()
    expect(screen.getByText(`notices and weather for ${role}`)).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Số liệu từ ứng dụng' })).toHaveTextContent('Ao đang nuôi')
    expect(screen.queryByText(teaText)).not.toBeInTheDocument()
    expect(container.textContent?.toLowerCase()).not.toContain('chè')
    expect(loadDashboardCards).toHaveBeenCalledWith(role, 'ST')
    noTeaQueries()
  })

  test('the neutral dashboard without a card says how to get one', async () => {
    tenantPacks([])
    const { container } = render(await page())
    expect(screen.queryByRole('region', { name: 'Số liệu từ ứng dụng' })).not.toBeInTheDocument()
    if (role === 'manager') expect(screen.getByRole('link', { name: /Kho ứng dụng/ })).toHaveAttribute('href', '/manager/app-store')
    else expect(screen.getByText('Hợp tác xã chưa có ứng dụng nào.')).toBeInTheDocument()
    expect(container.textContent?.toLowerCase()).not.toContain('chè')
  })

  test('a cooperative with tea-core keeps its blocks and has no card block without a card', async () => {
    tenantPacks(TEA)
    render(await page())
    expect(screen.getAllByText(teaText).length).toBeGreaterThan(0)
    expect(screen.queryByRole('region', { name: 'Số liệu từ ứng dụng' })).not.toBeInTheDocument()
    expect(screen.queryByText('Hợp tác xã chưa có ứng dụng nào.')).not.toBeInTheDocument()
  })

  test('a cooperative with tea-core gets the card block after its blocks when an app has a card', async () => {
    tenantPacks(TEA)
    ;(loadDashboardCards as jest.Mock).mockResolvedValue(cards)
    render(await page())
    const block = screen.getByRole('region', { name: 'Số liệu từ ứng dụng' })
    const tea = screen.getAllByText(teaText)[0]
    expect(tea.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})
