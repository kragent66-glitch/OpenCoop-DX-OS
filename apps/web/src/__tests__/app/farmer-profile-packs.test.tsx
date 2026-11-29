// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import FarmerProfilePage from '@/app/farmer/profile/page'

const findUnique = jest.fn()
jest.mock('@/auth', () => ({ auth: jest.fn().mockResolvedValue({ user: { id: 'u1', name: 'A', htxCode: 'XX' } }) }))
jest.mock('next/navigation', () => ({ redirect: jest.fn() }))
jest.mock('@/infrastructure/db/prisma.client', () => ({
  prisma: {
    household: { findFirst: jest.fn().mockResolvedValue({ id: 'h1', name: 'Hộ A', phone: '09', parcels: [] }) },
    htxProfile: { findUnique: (a: unknown) => findUnique(a) },
  },
}))
jest.mock('@/components/features/telegram/TelegramLinkCard', () => ({ TelegramLinkCard: () => null }))
jest.mock('@/components/features/farmer-web/SignOutButton', () => ({ SignOutButton: () => null }))
jest.mock('@/components/features/zalo/FarmerZaloOptOut', () => ({ FarmerZaloOptOut: () => <p>zalo opt-out</p> }))

describe('farmer profile page', () => {
  test('shows the Zalo opt-out for a cooperative with the tea pack', async () => {
    findUnique.mockResolvedValue({ name: 'HTX', enabled_packs: ['tea-core'] })
    render(await FarmerProfilePage())
    expect(screen.getByText('zalo opt-out')).toBeInTheDocument()
  })

  test('hides it for a cooperative without the pack', async () => {
    findUnique.mockResolvedValue({ name: 'HTX', enabled_packs: [] })
    render(await FarmerProfilePage())
    expect(screen.queryByText('zalo opt-out')).not.toBeInTheDocument()
  })
})
