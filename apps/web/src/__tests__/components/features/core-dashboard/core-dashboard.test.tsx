// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { AppCards } from '@/components/features/core-dashboard/AppCards'
import { CoreDashboard } from '@/components/features/core-dashboard/CoreDashboard'
import type { AppCard } from '@/lib/apps/app-dashboards'

jest.mock('@/components/features/dashboard/NoticesAndWeather', () => ({
  NoticesAndWeather: ({ role }: { role?: string }) => <p>notices and weather for {role}</p>,
}))

const card = (over: Partial<AppCard> = {}): AppCard => ({ appId: 'shrimp-farm', appName: 'Nuôi tôm', label: 'Ao đang nuôi', value: '12', unit: 'ao', status: 'ok', ...over })

describe('AppCards', () => {
  test('renders nothing without a card', () => {
    const { container } = render(<AppCards cards={[]} />)
    expect(container).toBeEmptyDOMElement()
  })

  test('shows label, value, unit and the app of each card', () => {
    render(<AppCards cards={[card()]} />)
    const region = screen.getByRole('region', { name: 'Số liệu từ ứng dụng' })
    expect(within(region).getByText('Ao đang nuôi')).toBeInTheDocument()
    expect(within(region).getByText('12')).toBeInTheDocument()
    expect(within(region).getByText('ao')).toBeInTheDocument()
    expect(within(region).getByText('Nuôi tôm')).toBeInTheDocument()
  })

  test.each([
    ['ok', 'Bình thường'],
    ['warn', 'Cần chú ý'],
    ['alert', 'Cảnh báo'],
  ] as const)('status %s has a text cue, not colour alone', (status, cue) => {
    render(<AppCards cards={[card({ status })]} />)
    expect(screen.getByText(cue)).toBeInTheDocument()
  })

  test('a card with an href is one link; without, no link', () => {
    render(<AppCards cards={[card({ href: '/manager/apps/shrimp-farm/ponds' }), card({ label: 'Không liên kết' })]} />)
    const links = screen.getAllByRole('link')
    expect(links).toHaveLength(1)
    expect(links[0]).toHaveAttribute('href', '/manager/apps/shrimp-farm/ponds')
    expect(within(links[0]).getByText('Ao đang nuôi')).toBeInTheDocument()
  })

  test('app text is rendered as text, never as markup', () => {
    const { container } = render(<AppCards cards={[card({ label: '<img src=x onerror=alert(1)>', appName: '<b>x</b>' })]} />)
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('b')).toBeNull()
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeInTheDocument()
  })
})

describe('CoreDashboard', () => {
  const props = { userName: 'Lan', htxName: 'HTX Tôm Sú', cards: [] as AppCard[] }

  test('greets the user, names the cooperative and shows the notices and weather block for the role', () => {
    render(<CoreDashboard role="officer" {...props} />)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Chào buổi (sáng|chiều|tối), Lan$/)
    expect(screen.getByText('HTX Tôm Sú')).toBeInTheDocument()
    expect(screen.getByText('notices and weather for officer')).toBeInTheDocument()
  })

  test('without a card a manager is told to open the app store', () => {
    render(<CoreDashboard role="manager" {...props} />)
    const link = screen.getByRole('link', { name: /Kho ứng dụng/ })
    expect(link).toHaveAttribute('href', '/manager/app-store')
    expect(screen.queryByRole('region', { name: 'Số liệu từ ứng dụng' })).not.toBeInTheDocument()
  })

  test.each(['officer', 'farmer', 'accountant'] as const)('without a card the %s is told the cooperative has no application yet', role => {
    render(<CoreDashboard role={role} {...props} />)
    expect(screen.getByText('Chưa có số liệu nào từ ứng dụng.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Kho ứng dụng/ })).not.toBeInTheDocument()
  })

  test('a farmer without a card is not told the cooperative has no app (the app may be in the menu without a card for the role)', () => {
    render(<CoreDashboard role="farmer" {...props} />)
    expect(screen.queryByText(/chưa có ứng dụng nào/i)).not.toBeInTheDocument()
    expect(screen.getByText('Chưa có số liệu nào từ ứng dụng.')).toBeInTheDocument()
  })

  test('with cards it shows them and no empty state', () => {
    render(<CoreDashboard role="manager" {...props} cards={[card()]} />)
    expect(screen.getByRole('region', { name: 'Số liệu từ ứng dụng' })).toBeInTheDocument()
    expect(screen.queryByText('Chưa có số liệu nào từ ứng dụng.')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Kho ứng dụng/ })).not.toBeInTheDocument()
  })

  test('renders no main landmark, the shell has one', () => {
    const { container } = render(<CoreDashboard role="manager" {...props} />)
    expect(container.querySelector('main')).toBeNull()
  })

  test('says nothing about tea', () => {
    const { container } = render(<CoreDashboard role="manager" {...props} />)
    expect(container.textContent?.toLowerCase()).not.toContain('chè')
  })
})
