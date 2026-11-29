// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { ManagerNotifications } from './ManagerNotifications'
import type { NotificationDTO } from '@/application/notification/get-notifications-usecase'

const notice: NotificationDTO = {
  id: 'direct', title: 'Lịch thu hái', detail: 'Vườn chè phía bắc', tone: 'green',
  read: false, created_at: '2026-11-29T02:30:00Z', link_url: '/manager/schedule',
}
let rows: NotificationDTO[]
let failNextWrite = false
let protectedRow = false

function renderInbox() {
  render(<SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
    <ManagerNotifications />
  </SWRConfig>)
}

beforeEach(() => {
  rows = [notice]
  protectedRow = false
  failNextWrite = false
  global.fetch = jest.fn(async (key: string, init?: RequestInit) => {
    const url = new URL(key, 'http://test.local')
    if (init?.method && failNextWrite) {
      failNextWrite = false
      return { ok: false, status: 503 }
    }
    if (init?.method === 'DELETE' && !protectedRow) rows = rows.filter(n => n.id !== url.searchParams.get('id'))
    if (init?.method === 'PUT') rows = rows.map(n => ({ ...n, read: true }))
    const filtered = url.searchParams.get('filter') === 'unread' ? rows.filter(n => !n.read) : rows
    const notifications = filtered.slice(0, Number(url.searchParams.get('limit') || 5))
    return { ok: true, status: 200, json: async () => ({ data: { notifications, unreadCount: notifications.filter(n => !n.read).length } }) }
  }) as unknown as typeof fetch
})

it('opens the persisted detail and destination and marks a single notification read', async () => {
  renderInbox()
  fireEvent.click(await screen.findByRole('button', { name: 'Xem Lịch thu hái' }))
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByRole('link', { name: 'Mở liên kết' })).toHaveAttribute('href', '/manager/schedule')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Đánh dấu đã đọc' }))
  expect(await screen.findByRole('button', { name: 'Chưa đọc (0)' })).toBeInTheDocument()
  expect(fetch).toHaveBeenCalledWith('/api/notifications', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ id: 'direct', action: 'mark-read' }) }))
})

it('requests bounded unread pages even when older unread rows are outside the all page', async () => {
  rows = Array.from({ length: 25 }, (_, i) => ({ ...notice, id: String(i), title: 'Tin ' + i, read: i < 22 }))
  renderInbox()
  fireEvent.click(await screen.findByRole('button', { name: 'Chưa đọc (3)' }))
  expect(await screen.findByText('Tin 24')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Tất cả (20+)' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Tải thêm thông báo' }))
  expect(await screen.findByRole('button', { name: 'Tất cả (25)' })).toBeInTheDocument()
})

it('retains the unsent announcement for retry after a failed request', async () => {
  renderInbox()
  fireEvent.click(screen.getByRole('button', { name: 'Gửi thông báo đến thành viên' }))
  const dialog = within(screen.getByRole('dialog'))
  fireEvent.change(dialog.getByLabelText('Tiêu đề'), { target: { value: 'Họp tổ' } })
  fireEvent.change(dialog.getByLabelText('Nội dung'), { target: { value: 'Sáng thứ hai' } })
  failNextWrite = true
  fireEvent.click(dialog.getByRole('button', { name: 'Gửi thông báo' }))
  expect(await dialog.findByRole('alert')).toBeVisible()
  expect(dialog.getByLabelText('Nội dung')).toHaveValue('Sáng thứ hai')
  fireEvent.click(dialog.getByRole('button', { name: 'Gửi thông báo' }))
  expect(await screen.findByText('Đã gửi thông báo đến thành viên.')).toBeVisible()
  expect(fetch).toHaveBeenCalledWith('/api/notifications/announce', expect.objectContaining({ method: 'POST', body: JSON.stringify({ title: 'Họp tổ', body: 'Sáng thứ hai' }) }))
})

it('keeps shared notices when a recipient-scoped delete does not remove them', async () => {
  protectedRow = true
  renderInbox()
  fireEvent.click(await screen.findByRole('button', { name: 'Xóa Lịch thu hái' }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Xóa khỏi hộp thư' }))
  expect(await screen.findByText(/chỉ xóa được thông báo cá nhân/i)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Xem Lịch thu hái' })).toBeVisible()
})

it.each([['?section=prices', true], ['javascript:void(0)', false]])('handles the stored destination %s', async (href, allowed) => {
  rows = [{ ...notice, link_url: String(href) }]
  renderInbox()
  fireEvent.click(await screen.findByRole('button', { name: 'Xem Lịch thu hái' }))
  const link = within(screen.getByRole('dialog')).queryByRole('link', { name: 'Mở liên kết' })
  if (allowed) expect(link).toHaveAttribute('href', href)
  else expect(link).toBeNull()
})
