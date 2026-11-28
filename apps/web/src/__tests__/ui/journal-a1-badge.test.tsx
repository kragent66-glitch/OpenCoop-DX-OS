// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { OfficerJournalApproval } from '@/app/officer/journal/_components/officer-journal-approval'

const entry = (id: string, parcel: string) => ({
  id,
  parcel_code: parcel,
  parcel_id: `p-${id}`,
  activity_type: 'SPRAYING',
  entry_date: '2026-11-27T00:00:00.000Z',
  status: 'PENDING_APPROVAL',
  activities: [{ activity_detail: 'Phun ngừa sâu', product_name: 'Actara', dosage: '1 g', withdrawal_days: 3 }],
})

const respond = (body: unknown) => ({ ok: true, status: 200, json: async () => body })

beforeEach(() => {
  global.fetch = jest.fn(async (url: string) => {
    if (url.startsWith('/api/journal?')) return respond({ data: [entry('e1', 'P1'), entry('e2', 'P2'), entry('e3', 'P3')], meta: { total: 3 } })
    if (url === '/api/journal/review-status') return respond({ data: { e1: 'pass', e2: 'flag' } })
    return respond({ data: [] })
  }) as unknown as typeof fetch
})

test('each entry with an open A1 proposal shows its verdict, an entry without one shows no badge', async () => {
  render(<OfficerJournalApproval />)
  await screen.findByText('P1')
  expect(screen.getByText('AI A1: Đạt quy tắc')).toBeInTheDocument()
  expect(screen.getByText('AI A1: Cần kiểm tra')).toBeInTheDocument()
  expect(screen.getAllByText(/AI A1:/)).toHaveLength(2)
})

test('one verdict request for the whole list, not one per row', async () => {
  render(<OfficerJournalApproval />)
  await screen.findByText('P1')
  const calls = (global.fetch as jest.Mock).mock.calls.map(([url]) => String(url))
  expect(calls.filter(url => url === '/api/journal/review-status')).toHaveLength(1)
})
