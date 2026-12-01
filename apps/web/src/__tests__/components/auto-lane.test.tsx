// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { AutoLane } from '@/components/features/agent/AutoLane'
import { ProposalInbox } from '@/components/features/agent/ProposalInbox'
import { makeItem, mockApi, ok } from './proposal.fixture'

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))
jest.mock('@/lib/api/redirect-to-login', () => ({ redirectToLogin: jest.fn() }))

const RAN_ID = '00000000-0000-0000-0000-000000000007'
const SCHEDULED_ID = '00000000-0000-0000-0000-000000000008'

const autopilot = {
  enabled: true,
  enabled_by_name: 'Anh Quản lý',
  enabled_at: '2026-11-30T01:00:00.000Z',
  stopped_at: null,
  stop_reason: null,
  daily_cap: 5,
  unlocked_kinds: [],
  kinds: [],
  today: {
    ran: 1,
    blocked: 0,
    pending: 1,
    items: [
      {
        proposal_id: RAN_ID,
        kind: 'notification.internal',
        title_vi: 'Thông báo nội bộ',
        preview: 'Nhắc lịch thu hái',
        ran_at: '2026-12-01T01:00:00.000Z',
        status: 'executed',
      },
    ],
  },
}

const scheduled = makeItem({
  id: SCHEDULED_ID,
  kind: 'notification.internal',
  titleVi: 'Nhắc lịch chăm sóc',
  runAt: '2026-12-01T05:00:00.000Z',
})

describe('AutoLane', () => {
  test('a manager gets a link to the ran item; an officer sees the same item as plain text', async () => {
    mockApi((url) => {
      if (url === '/api/agent/autopilot') return ok(autopilot)
      if (url.startsWith('/api/agent/proposals?')) return ok([])
      return { status: 404, body: {} }
    })
    const { unmount } = render(<AutoLane role="manager" />)
    expect(await screen.findByText('Nhắc lịch thu hái')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Mở đề xuất' })).toHaveAttribute('href', `/manager/ai?proposal=${RAN_ID}`)
    unmount()

    mockApi((url) => {
      if (url === '/api/agent/autopilot') return ok(autopilot)
      if (url.startsWith('/api/agent/proposals?')) return ok([])
      return { status: 404, body: {} }
    })
    render(<AutoLane role="officer" />)
    expect(await screen.findByText('Nhắc lịch thu hái')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Mở đề xuất' })).not.toBeInTheDocument()
  })

  test('shows the scheduled item with a Chặn button that posts the block and reloads, with one list request per load', async () => {
    let blocked = false
    let listCalls = 0
    const fetchMock = mockApi((url, init) => {
      if (url === '/api/agent/autopilot') return ok(autopilot)
      if (url === '/api/agent/campaigns/today') return ok({ campaign: null })
      if (url.startsWith('/api/agent/proposals?')) {
        listCalls += 1
        return ok(blocked ? [] : [scheduled])
      }
      if (url === `/api/agent/proposals/${SCHEDULED_ID}/block` && init?.method === 'POST') {
        blocked = true
        return ok({ outcome: 'blocked' })
      }
      return { status: 404, body: {} }
    })

    render(<ProposalInbox role="manager" autoLane={<AutoLane role="manager" />} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Chặn' }))

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(`/api/agent/proposals/${SCHEDULED_ID}/block`, expect.objectContaining({ method: 'POST' }))
    )
    await waitFor(() => expect(screen.queryByText('Nhắc lịch chăm sóc')).not.toBeInTheDocument())
    // The inbox owns the one open-list request; the auto lane does not fetch it again.
    expect(listCalls).toBe(2)
  })

  test('an empty day says so, and a failed load shows the load error', async () => {
    mockApi((url) => {
      if (url === '/api/agent/autopilot') return ok({ ...autopilot, enabled: false, today: { ran: 0, blocked: 0, pending: 0, items: [] } })
      if (url.startsWith('/api/agent/proposals?')) return ok([])
      return { status: 404, body: {} }
    })
    const { unmount } = render(<AutoLane role="manager" />)
    expect(await screen.findByText('Chưa có việc tự chạy hôm nay')).toBeInTheDocument()
    unmount()

    mockApi(() => ({ status: 500, body: {} }))
    render(<AutoLane role="manager" />)
    expect(await screen.findByText('Không thể tải dữ liệu. Vui lòng thử lại sau.')).toBeInTheDocument()
  })
})
