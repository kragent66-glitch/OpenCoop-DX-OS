// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { render, screen } from '@testing-library/react'
import { prisma } from '@/infrastructure/db/prisma.client'
import ManagerBulletinPage from '@/app/manager/bulletin/page'

jest.mock('@/auth', () => ({ auth: jest.fn().mockResolvedValue({ user: { htxCode: 'TC' } }) }))
jest.mock('@/infrastructure/db/prisma.client', () => ({ prisma: { bulletin: { findMany: jest.fn().mockResolvedValue([]) } } }))
jest.mock('@/components/features/bulletin/WeatherSection', () => ({ WeatherSection: () => null }))
jest.mock('@/components/features/bulletin/ListenBulletinButton', () => ({ ListenBulletinButton: () => null }))

test('manager bulletin page shows the empty state, not sample bulletins, when there is none', async () => {
  render(await ManagerBulletinPage({}))
  expect(screen.getByText('Chưa có bản tin nào')).toBeInTheDocument()
  expect(screen.getByText('0 bản tin')).toBeInTheDocument()
})

test('keeps the cooperative scope and selected category when switching to all published bulletins', async () => {
  render(await ManagerBulletinPage({ searchParams: { category: 'weather', view: 'all' } }))
  expect(prisma.bulletin.findMany).toHaveBeenCalledWith({
    where: { status: 'published', OR: [{ htx_code: 'TC' }, { htx_code: null }] },
    orderBy: { created_at: 'desc' },
    take: 50,
  })
  expect(screen.getByRole('link', { name: 'Thời tiết' })).toHaveAttribute('aria-current', 'page')
  expect(screen.getByRole('link', { name: 'Thu gọn danh sách bản tin' })).toHaveAttribute('href', '/manager/bulletin?category=weather')
  expect(screen.getByRole('link', { name: 'Thị trường' })).toHaveAttribute('href', '/manager/bulletin?view=all&category=market')
})

test('removes model traces and reports an empty source list accurately', async () => {
  jest.mocked(prisma.bulletin.findMany).mockImplementationOnce(jest.fn().mockResolvedValue([
    { id: 'tea', commodity: 'Chè', bulletin_vi: '<think>private</think>Tin thị trường', sources_json: [], created_at: new Date() },
    { id: 'empty', commodity: 'Ẩn', bulletin_vi: '<think>private', sources_json: null, created_at: new Date() },
  ]))
  render(await ManagerBulletinPage({}))
  expect(screen.getByText('1 bản tin')).toBeInTheDocument()
  expect(screen.getByText('Tin thị trường')).toBeInTheDocument()
  expect(screen.getByText('Chưa có nguồn đã kiểm chứng')).toBeInTheDocument()
  expect(screen.queryByText(/private/)).toBeNull()
})
