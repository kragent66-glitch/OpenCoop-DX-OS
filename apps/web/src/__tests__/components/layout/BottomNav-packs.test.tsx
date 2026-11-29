// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { BottomNav } from '@/components/layout/BottomNav/BottomNav'
import { toNavItems } from '@/lib/navigation/nav-items'
import { menuFor, type Role } from '@/lib/navigation/role-menus'

jest.mock('next/navigation', () => ({ usePathname: () => '/x' }))

// What the bottom navigation showed before the menus moved: the first four entries of the pinned menu.
const TODAY: Record<Role, string[]> = {
  manager: ['Tổng quan', 'Lịch thu hái', 'Duyệt nhật ký', 'Vùng trồng'],
  officer: ['Tổng quan', 'Lịch thu hái', 'Bản đồ', 'Nông hộ'],
  farmer: ['Tổng quan', 'Lịch thu hái', 'Nhật ký', 'Sổ tiền'],
  accountant: ['Tổng quan', 'Bàn cân', 'Phiếu cân', 'Vật tư'],
}

describe('BottomNav', () => {
  test.each(Object.keys(TODAY) as Role[])('%s with tea-core shows the same four entries as before', (role) => {
    render(<BottomNav navItems={toNavItems(menuFor(role, ['tea-core']))} />)
    expect(screen.getAllByRole('link').map((a) => a.textContent)).toEqual(TODAY[role])
    expect(menuFor(role, ['tea-core']).slice(0, 4).some((entry) => entry.hidden)).toBe(false)
  })

  test('a farmer without the pack never sees the hidden account entry', () => {
    render(<BottomNav navItems={toNavItems(menuFor('farmer', []))} />)
    expect(screen.getAllByRole('link').map((a) => a.textContent)).toEqual(['Tổng quan', 'Bản tin', 'Thông báo'])
  })
})
