// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { render, screen } from '@testing-library/react'
import OfficerBulletinPage from '@/app/officer/bulletin/page'

jest.mock('@/lib/auth/core-token', () => ({ getCoreToken: jest.fn() }))
jest.mock('@/auth', () => ({ auth: jest.fn().mockResolvedValue({ user: { htxCode: 'TC' } }) }))
jest.mock('@/infrastructure/core/gateway-bulletin-reader', () => ({ GatewayBulletinReader: jest.fn().mockImplementation(() => ({ findRecent: async () => [] })) }))
jest.mock('@/components/features/bulletin/WeatherSection', () => ({ WeatherSection: () => null }))
jest.mock('@/components/features/bulletin/ListenBulletinButton', () => ({ ListenBulletinButton: () => null }))

test('officer bulletin page shows the empty state, not sample bulletins, when there is none', async () => {
  render(await OfficerBulletinPage({}))
  expect(screen.getByText('Chưa có bản tin nào')).toBeInTheDocument()
  expect(screen.getByText('0 bản tin')).toBeInTheDocument()
})
