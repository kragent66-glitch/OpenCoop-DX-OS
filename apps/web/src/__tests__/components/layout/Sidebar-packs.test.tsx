// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { Sidebar } from '@/components/layout/Sidebar/Sidebar'

jest.mock('next/navigation', () => ({ usePathname: () => '/farmer/dashboard' }))
jest.mock('@/app/actions/signout-action', () => ({ signOutAction: jest.fn() }))

const core = { label: 'Tổng quan', href: '/farmer/dashboard', icon: <span /> }
const tea = { label: 'Nhật ký', href: '/farmer/journal', icon: <span />, pack: 'tea-core' }

const openAccountMenu = (items: typeof core[]) => {
  render(<Sidebar navItems={items} role="farmer" userName="Nông Hộ" />)
  fireEvent.click(screen.getByRole('button', { name: /Nông Hộ/ }))
}

describe('Sidebar tea link', () => {
  test('shows "Thửa chè của tôi" when the menu has a tea entry', () => {
    openAccountMenu([core, tea])
    expect(screen.getByText('Thửa chè của tôi')).toBeInTheDocument()
  })

  test('hides it when the menu has no tea entry', () => {
    openAccountMenu([core])
    expect(screen.queryByText('Thửa chè của tôi')).not.toBeInTheDocument()
    expect(screen.getByText('Tài khoản của tôi')).toBeInTheDocument()
  })
})

describe('Sidebar handbook link', () => {
  test('a farmer without a tea entry has no link to the tea handbook', () => {
    openAccountMenu([core])
    expect(screen.queryByText('Hướng dẫn sử dụng')).not.toBeInTheDocument()
    expect(screen.getByText('Gọi cán bộ kỹ thuật')).toBeInTheDocument()
  })

  test('a farmer with a tea entry keeps the link to /farmer/handbook', () => {
    openAccountMenu([core, tea])
    expect(screen.getByRole('link', { name: /Hướng dẫn sử dụng/ })).toHaveAttribute('href', '/farmer/handbook')
  })
})
