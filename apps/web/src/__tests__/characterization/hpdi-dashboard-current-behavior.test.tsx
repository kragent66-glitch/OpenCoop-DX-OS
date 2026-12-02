// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// WP03-01 characterization of what the manager dashboard shows for HPDI (PF-02 display, PF-07 branch).
import React from 'react'
import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { auth } from '@/auth'
import { computeHpdiMaturity, type HpdiRawMetrics } from '@/domain/hpdi/hpdi-maturity'
import { loadHpdiMaturity } from '@/lib/board/hpdi-data'
import { HpdiMaturityCard } from '@/components/features/board/HpdiMaturityCard'
import ManagerDashboard from '@/app/manager/dashboard/page'

jest.mock('@/auth', () => ({ auth: jest.fn() }))
jest.mock('next/navigation', () => ({ redirect: jest.fn() }))
jest.mock('@/lib/api/tenant', () => ({ requireTenant: jest.fn().mockResolvedValue({ userId: 'u1', role: 'manager', htxCode: 'TC', htxProfileId: 'dummy' }) }))
jest.mock('@/infrastructure/db/prisma.client', () => ({ prisma: { journalEntry: { findMany: jest.fn().mockResolvedValue([]) } } }))
jest.mock('@/infrastructure/db/repositories/PrismaHtxProfileRepository', () => ({ PrismaHtxProfileRepository: jest.fn() }))
jest.mock('@/infrastructure/db/repositories/prisma-installed-app-repository', () => ({ PrismaInstalledAppRepository: jest.fn().mockImplementation(() => ({ isEnabledFor: jest.fn().mockResolvedValue(false) })) }))
jest.mock('@/application/useCases/GetHtxProfileUseCase', () => ({
  GetHtxProfileUseCase: jest.fn().mockImplementation(() => ({ execute: jest.fn().mockResolvedValue({ id: 'dummy', name: 'HTX Core', enabledPacks: [] }) })),
}))
jest.mock('@/lib/board/director-board-data', () => ({ loadDirectorBoard: jest.fn() }))
jest.mock('@/lib/board/hpdi-data', () => ({ loadHpdiMaturity: jest.fn() }))
jest.mock('@/lib/apps/dashboard-loader', () => ({ loadDashboardCards: jest.fn().mockResolvedValue([]) }))
jest.mock('@/components/features/core-dashboard/CoreDashboard', () => ({ CoreDashboard: () => <div data-testid="core-dashboard" /> }))
jest.mock('@/components/features/dashboard/NoticesAndWeather', () => ({ NoticesAndWeather: () => null, RainAlert: () => null }))
jest.mock('@/components/features/dashboard/PendingJournals', () => ({ PendingJournals: () => null }))

const empty: HpdiRawMetrics = {
  journalTotal: 0, journalReviewed: 0, ticketTotal: 0, tickets30d: 0, tickets30dValid: 0, tickets30dWithCycle: 0,
  householdTotal: 0, householdLinked: 0, batchesFinished30d: 0, batchesInBand30d: 0, aiSample: 0, aiMatched: 0,
  phiPassed30d: 0, phiTickets30d: 0, sensorParcels: 0, sensorParcelsFresh24h: 0, proposalsDecided30d: 0, proposalsApproved30d: 0,
}

describe('HPDI dashboard current behavior', () => {
  it('CURRENT (PF-02, to flip in WP03-03): the card shows "100 / 100" for 5 reviewed journals with no H/D/I evidence', () => {
    const { container } = render(<HpdiMaturityCard hpdi={computeHpdiMaturity({ ...empty, journalTotal: 5, journalReviewed: 5 })} />)
    expect(container.querySelector('p[class*="bigValue"]')).toHaveTextContent('100 / 100')
    expect(screen.getAllByText('Chưa đủ dữ liệu để tính').length).toBe(3) // H, D, I unscored, yet the overall is a full 100
  })

  it('CURRENT (PF-07): a tenant with enabledPacks [] gets CoreDashboard and loadHpdiMaturity is never called (no assessment card, no "not assessed" state)', async () => {
    ;(auth as jest.Mock).mockResolvedValue({ user: { role: 'manager', name: 'Anh' } })
    render(await ManagerDashboard())
    expect(screen.getByTestId('core-dashboard')).toBeInTheDocument()
    expect(loadHpdiMaturity).not.toHaveBeenCalled()
    expect(screen.queryByRole('region', { name: 'Mức trưởng thành H-P-D-I' })).not.toBeInTheDocument()
  })
})
