// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { ProposalInbox } from '@/components/features/agent/ProposalInbox'
import { baseRoute, makeItem, mockApi, ok } from './proposal.fixture'

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))
jest.mock('@/lib/api/redirect-to-login', () => ({ redirectToLogin: jest.fn() }))

const ID = (n: number) => `00000000-0000-0000-0000-00000000000${n}`
const BATCH_URL = '/api/agent/proposals/batch-decision'

const items = [
  makeItem({ id: ID(1), titleVi: 'Duyệt một' }),
  makeItem({ id: ID(2), titleVi: 'Duyệt hai' }),
  makeItem({ id: ID(3), titleVi: 'Duyệt ba' }),
]

/** The request bodies sent to the batch route, in order. */
function batchBodies(fetchMock: jest.Mock): { ids: string[]; decision: string; note?: string }[] {
  return fetchMock.mock.calls
    .filter(([url]) => url === BATCH_URL)
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)))
}

describe('BatchBar: approve a batch of the same kind', () => {
  test('sends the selected ids in one call, re-sends not_processed rows once, then offers a manual re-send', async () => {
    const fetchMock = mockApi((url, init) => {
      if (url !== BATCH_URL) return baseRoute(url, items) ?? { status: 404, body: {} }
      // The server leaves ID 2 unprocessed (its budget ran out) on the first call and on the re-send.
      const body = JSON.parse(String(init?.body))
      const results = body.ids.map((id: string) => ({ id, outcome: id === ID(2) ? 'not_processed' : 'executed' }))
      return ok({ results })
    })

    render(<ProposalInbox role="manager" />)
    await screen.findByText('Duyệt một')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn đề xuất: Duyệt một' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn đề xuất: Duyệt hai' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn đề xuất: Duyệt ba' }))
    fireEvent.click(screen.getByRole('button', { name: 'Duyệt 3 đề xuất' }))

    await waitFor(() => expect(batchBodies(fetchMock)).toHaveLength(2))
    expect(batchBodies(fetchMock)[0]).toEqual({ ids: [ID(1), ID(2), ID(3)], decision: 'approve' })
    expect(batchBodies(fetchMock)[1]).toEqual({ ids: [ID(2)], decision: 'approve' })

    expect(await screen.findByRole('button', { name: 'Gửi lại' })).toBeInTheDocument()
    expect(batchBodies(fetchMock)).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'Gửi lại' }))
    await waitFor(() => expect(batchBodies(fetchMock)).toHaveLength(3))
    expect(batchBodies(fetchMock)[2]).toEqual({ ids: [ID(2)], decision: 'approve' })
  })

  test('rejecting a batch needs one note for the whole batch', async () => {
    const fetchMock = mockApi((url) => baseRoute(url, items) ?? { status: 404, body: {} })

    render(<ProposalInbox role="manager" />)
    await screen.findByText('Duyệt một')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn đề xuất: Duyệt một' }))
    fireEvent.click(screen.getByRole('button', { name: 'Từ chối 1 đề xuất' }))

    expect(await screen.findByText('Vui lòng nhập lý do từ chối')).toBeInTheDocument()
    expect(batchBodies(fetchMock)).toHaveLength(0)
  })
})
