// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { ConversationListPanel } from '@/components/features/care/ConversationListPanel'
import { buildConversationsUrl, relativeTime } from '@/components/features/care/care-format'

const fetchJsonMock = jest.fn()
jest.mock('@/lib/api/fetch-json', () => ({
  fetchJson: (...args: unknown[]) => fetchJsonMock(...args),
  LOAD_FAILED_MESSAGE: 'Không thể tải dữ liệu. Vui lòng thử lại sau.',
}))

const ID = 'a1b2c3d4-0000-4000-8000-000000000001'

function item(overrides: Record<string, unknown> = {}) {
  const now = new Date().toISOString()
  return {
    id: ID,
    channel: 'telegram',
    kind: 'sales',
    status: 'open',
    customer_label: 'Khách #a1b2',
    assigned_to: null,
    assigned_to_me: false,
    handed_off_at: null,
    last_message_at: now,
    created_at: now,
    last_message: { role: 'user', content: 'Trà ô long còn không?' },
    ...overrides,
  }
}

function pageOf(items: unknown[], total = items.length) {
  return { data: { items, total, page: 1, page_size: 20 } }
}

beforeEach(() => {
  jest.clearAllMocks()
  fetchJsonMock.mockResolvedValue(pageOf([item()]))
})

describe('ConversationListPanel', () => {
  test('shows the loading state while the first page is on its way', () => {
    fetchJsonMock.mockReturnValue(new Promise(() => undefined))
    render(<ConversationListPanel basePath="/manager" />)
    expect(screen.getByRole('status')).toHaveTextContent('Đang tải hội thoại...')
  })

  test('shows the empty state when the cooperative has no conversation yet', async () => {
    fetchJsonMock.mockResolvedValue(pageOf([]))
    render(<ConversationListPanel basePath="/manager" />)
    expect(await screen.findByText('Chưa có hội thoại nào')).toBeInTheDocument()
  })

  test('shows an alert with a retry when the list fails to load', async () => {
    fetchJsonMock.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(pageOf([item()]))
    render(<ConversationListPanel basePath="/manager" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Không thể tải dữ liệu')
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }))
    expect(await screen.findByText('Khách #a1b2')).toBeInTheDocument()
  })

  test('renders each row with channel, customer, role-prefixed preview, status and who holds it', async () => {
    fetchJsonMock.mockResolvedValue(
      pageOf([
        item(),
        item({
          id: 'b2',
          channel: 'zalo',
          kind: 'cs',
          status: 'handed_off',
          assigned_to: 'me',
          assigned_to_me: true,
          customer_label: 'Khách #b2b2',
          last_message: { role: 'staff', content: 'Dạ cô xem giúp em đơn này.' },
        }),
      ])
    )
    render(<ConversationListPanel basePath="/manager" />)

    const first = (await screen.findByText('Khách #a1b2')).closest('a') as HTMLAnchorElement
    expect(first).toHaveAttribute('href', `/manager/conversations/${ID}`)
    expect(within(first).getByText('Telegram')).toBeInTheDocument()
    expect(within(first).getByText('Khách: Trà ô long còn không?')).toBeInTheDocument()
    expect(within(first).getByText('Đang mở')).toBeInTheDocument()

    const second = screen.getByText('Khách #b2b2').closest('a') as HTMLAnchorElement
    expect(within(second).getByText('Zalo')).toBeInTheDocument()
    expect(within(second).getByText('Cán bộ: Dạ cô xem giúp em đơn này.')).toBeInTheDocument()
    expect(within(second).getByText('Người đang tiếp nhận')).toBeInTheDocument()
    expect(within(second).getByText('Bạn đang tiếp nhận')).toBeInTheDocument()
    expect(within(first).queryByText('Bạn đang tiếp nhận')).not.toBeInTheDocument()
  })

  test('changing a filter asks the API with the matching query string and goes back to page 1', async () => {
    fetchJsonMock.mockResolvedValue(pageOf([item()], 45))
    render(<ConversationListPanel basePath="/manager" />)
    await screen.findByText('Khách #a1b2')
    expect(fetchJsonMock).toHaveBeenLastCalledWith('/api/agent/conversations?page=1')

    fireEvent.change(screen.getByLabelText('Loại'), { target: { value: 'cs' } })
    await waitFor(() => expect(fetchJsonMock).toHaveBeenLastCalledWith('/api/agent/conversations?kind=cs&page=1'))

    fireEvent.change(screen.getByLabelText('Trạng thái'), { target: { value: 'handed_off' } })
    await waitFor(() =>
      expect(fetchJsonMock).toHaveBeenLastCalledWith('/api/agent/conversations?kind=cs&status=handed_off&page=1')
    )
  })

  test('pages forward and backward within the total', async () => {
    fetchJsonMock.mockResolvedValue(pageOf([item()], 45))
    render(<ConversationListPanel basePath="/manager" />)
    expect(await screen.findByText('Trang 1 / 3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Trang trước' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }))
    await waitFor(() => expect(fetchJsonMock).toHaveBeenLastCalledWith('/api/agent/conversations?page=2'))
    expect(await screen.findByText('Trang 2 / 3')).toBeInTheDocument()
  })
})

describe('care-format helpers', () => {
  test('buildConversationsUrl leaves out empty filters', () => {
    expect(buildConversationsUrl({ kind: '', status: '' }, 3)).toBe('/api/agent/conversations?page=3')
    expect(buildConversationsUrl({ kind: 'sales', status: 'closed' }, 1)).toBe(
      '/api/agent/conversations?kind=sales&status=closed&page=1'
    )
  })

  test('relativeTime speaks Vietnamese in the largest sensible unit', () => {
    const now = Date.UTC(2026, 11, 2, 12, 0, 0)
    expect(relativeTime(new Date(now - 5 * 60_000).toISOString(), now)).toBe('5 phút trước')
    expect(relativeTime(new Date(now - 3 * 3_600_000).toISOString(), now)).toBe('3 giờ trước')
    expect(relativeTime('not a date', now)).toBe('')
  })
})
