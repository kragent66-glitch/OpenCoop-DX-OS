// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import ManagerLayout from '@/app/manager/layout'
import OfficerLayout from '@/app/officer/layout'
import FarmerLayout from '@/app/farmer/layout'
import AccountantLayout from '@/app/accountant/layout'

const getProfile = jest.fn()
let path: string | null = null

jest.mock('@/lib/auth/core-token', () => ({ getCoreToken: jest.fn() }))
jest.mock('next/headers', () => ({ headers: () => ({ get: () => path }) }))
jest.mock('@/lib/apps/feed-loader', () => ({ loadAppFeed: jest.fn() }))
jest.mock('@/auth', () => ({ auth: jest.fn() }))
jest.mock('next/navigation', () => ({ redirect: jest.fn() }))
jest.mock('@/infrastructure/db/prisma.client', () => ({ prisma: {} }))
jest.mock('@/infrastructure/db/agent/PostgresStaffTaskRepository', () => ({
  PostgresStaffTaskRepository: jest.fn().mockImplementation(() => ({ openCountByAssignee: jest.fn().mockResolvedValue(new Map()) })),
}))
jest.mock('@/infrastructure/db/agent/PrismaProposalRepository', () => ({
  PrismaProposalRepository: jest.fn().mockImplementation(() => ({ countOpen: jest.fn().mockResolvedValue(0) })),
}))
jest.mock('@/infrastructure/db/repositories/PrismaHtxProfileRepository', () => ({
  PrismaHtxProfileRepository: jest.fn().mockImplementation(() => ({ getProfile: () => getProfile() })),
}))
jest.mock('@/infrastructure/db/repositories/prisma-installed-app-repository', () => ({
  PrismaInstalledAppRepository: jest.fn().mockImplementation(() => ({ list: async () => [] })),
}))
jest.mock('@/components/layout/AppShell', () => ({
  AppShell: ({ children, navItems }: { children: ReactNode; navItems: { label: string }[] }) => (
    <div><span data-testid="labels">{navItems.map((item) => item.label).join('|')}</span>{children}</div>
  ),
}))

describe.each([
  ['manager', ManagerLayout, '/manager/leaf-tickets'],
  ['officer', OfficerLayout, '/officer/journal'],
  ['farmer', FarmerLayout, '/farmer/ledger'],
  ['accountant', AccountantLayout, '/accountant/weighing'],
])('%s layout pack check', (role, Layout, teaPath) => {
  const renderLayout = async () => {
    ;(auth as jest.Mock).mockResolvedValue({ user: { id: 'u1', role, name: 'A', htxCode: 'XX' } })
    render(await Layout({ children: <p>page content</p> }))
  }

  beforeEach(() => {
    ;(redirect as unknown as jest.Mock).mockClear()
    path = null
  })

  test('sends a cooperative without the pack from a tea page to its dashboard', async () => {
    getProfile.mockResolvedValue({ name: 'HTX', address: 'A', enabledPacks: [] })
    path = teaPath
    await renderLayout()
    expect(redirect).toHaveBeenCalledWith(`/${role}/dashboard`)
    expect(screen.getByTestId('labels')).not.toHaveTextContent(/Phiếu cân|Nhật ký|Lịch thu hái|Bàn cân|Sổ tiền/)
  })

  test('renders a tea page for a cooperative with the pack', async () => {
    getProfile.mockResolvedValue({ name: 'HTX', address: 'A', enabledPacks: ['tea-core'] })
    path = teaPath
    await renderLayout()
    expect(redirect).not.toHaveBeenCalled()
    expect(screen.getByText('page content')).toBeInTheDocument()
  })

  test('does not redirect a core page, or a request without the header', async () => {
    getProfile.mockResolvedValue({ name: 'HTX', address: 'A', enabledPacks: [] })
    path = `/${role}/dashboard`
    await renderLayout()
    path = null
    await renderLayout()
    expect(redirect).not.toHaveBeenCalled()
  })
})
