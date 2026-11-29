/* SPDX-License-Identifier: MIT */
/* SPDX-FileCopyrightText: 2026 OpenTea Developers */

import React from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import ManagerLotsPage from '@/app/manager/lots/page'

const published = [
  { id: 'a', lot_code: 'TC-001', commodity: 'Chè xanh', status: 'QR_EXPORTED', actual_weight_kg: 25, estimated_weight_kg: 27, created_at: '2026-10-16' },
  { id: 'b', lot_code: 'TC-002', commodity: 'Ô long', status: 'READY', estimated_weight_kg: 0, created_at: '2026-10-17' },
]

afterEach(() => jest.restoreAllMocks())

test('keeps published-lot navigation, selected-lot recall and truthful progress across filters', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ data: published }) })
  render(<ManagerLotsPage />)
  const first = await screen.findByRole('complementary', { name: 'Lô TC-001' })
  expect(global.fetch).toHaveBeenCalledWith('/api/lots?visibility=published')
  expect(within(first).getByText('25 kg')).toBeInTheDocument()
  expect(within(first).getByRole('link', { name: 'Xem trang truy xuất' })).toHaveAttribute('href', '/lot/TC-001')
  expect(screen.getByRole('link', { name: 'Mở QR lô TC-001' })).toHaveAttribute('href', '/lot/TC-001')
  expect(screen.getByRole('link', { name: 'Đóng lô từ mẻ' })).toHaveAttribute('href', '/manager/lots/from-batches')
  expect(screen.getByRole('link', { name: 'TC-001' })).toHaveAttribute('href', '/manager/lots/a')
  expect(screen.getAllByRole('columnheader')).toHaveLength(6)

  const secondRow = screen.getByRole('row', { name: /TC-002/ })
  fireEvent.keyDown(secondRow, { key: 'Enter' })
  expect(secondRow).toHaveAttribute('aria-selected', 'true')
  const second = screen.getByRole('complementary', { name: 'Lô TC-002' })
  expect(within(second).getByText('0 kg')).toBeInTheDocument()
  expect(within(second).getByText('Cấp mã QR truy xuất')).toHaveAttribute('data-done', 'false')
  expect(within(second).getByRole('link', { name: 'Mở chi tiết lô' })).toHaveAttribute('href', '/manager/lots/b')
  expect(within(second).queryByRole('link', { name: 'Xem trang truy xuất' })).not.toBeInTheDocument()
  expect(within(secondRow).queryByRole('link', { name: /Mở QR/ })).not.toBeInTheDocument()

  ;(global.fetch as jest.Mock).mockResolvedValueOnce({ ok: false, json: async () => ({ error: { message: 'Không thể truy hồi.' } }) })
  fireEvent.click(within(second).getByRole('button', { name: 'Truy hồi lô TC-002' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Không thể truy hồi.')
  expect(global.fetch).toHaveBeenCalledWith('/api/lineage?kind=lot&code=TC-002&direction=backward')

  fireEvent.click(screen.getByRole('button', { name: 'Đã xuất QR · 1' }))
  expect(screen.getByRole('complementary')).toHaveAccessibleName('Lô TC-001')
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Ô LONG' } })
  expect(screen.getByText('Không tìm thấy lô hàng nào.')).toBeInTheDocument()
  expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Tất cả · 2' }))
  expect(screen.getByRole('complementary')).toHaveAccessibleName('Lô TC-002')
})
