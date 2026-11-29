// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { ProposalInbox, type ProposalInboxItem } from '@/components/features/agent/ProposalInbox'

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))
jest.mock('@/lib/api/redirect-to-login', () => ({ redirectToLogin: jest.fn() }))

const base: ProposalInboxItem = {
  id: '00000000-0000-0000-0000-000000000011',
  agent: 'cross-check',
  kind: 'notification.internal',
  titleVi: 'Thông báo nội bộ',
  reasonVi: 'Ứng thuốc chưa có nhật ký phun',
  risk: 'low',
  status: 'proposed',
  createdAt: '2026-11-25T01:00:00.000Z',
  expiresAt: '2099-01-01T00:00:00.000Z',
  preview: [],
  canDecide: true,
  editableFields: ['note_vi'],
  payload: {},
  evidence: { rows: [], sha256: 'x' },
}

const advanceNotice: ProposalInboxItem = {
  ...base,
  payload: {
    template: 'advance_without_spraying',
    slots: { household_id: 'hh-1', parcel_codes: ['TC-A1'], advanced_on: '2026-11-10', grace_days: 10 },
    subjects: ['cross-check:advance:adv1'],
  },
  evidence: {
    sha256: 'e1',
    rows: [
      {
        table: 'input_advances',
        id: 'adv1',
        sha256: 'a',
        values: { id: 'adv1', household_id: 'hh-1', item_id: 'it-1', quantity_milli: 2500, advanced_on: '2026-11-10', status: 'VALID', settlement_id: null },
      },
    ],
  },
}

const ticketNotice: ProposalInboxItem = {
  ...base,
  id: '00000000-0000-0000-0000-000000000012',
  payload: {
    template: 'weighing_over_norm',
    slots: { parcel_code: 'TC-A1', area_ha: 1, kg: 2500, norm_kg: 2430 },
    subjects: ['cross-check:norm:pa1:cy1:0'],
  },
  evidence: {
    sha256: 'e2',
    rows: [
      {
        table: 'fresh_leaf_tickets',
        id: 'tk-1',
        sha256: 't',
        values: {
          id: 'tk-1',
          household_id: 'hh-1',
          parcel_id: 'pc-1',
          cycle_id: null,
          weighed_at: '2026-11-20T02:15:30.000Z',
          net_kg_milli: 705000,
          status: 'VALID',
        },
      },
    ],
  },
}

const respondWith = (data: ProposalInboxItem[]) => {
  global.fetch = jest.fn(async (url: string) => {
    if (String(url).startsWith('/api/agent/proposals')) return { ok: true, status: 200, json: async () => ({ data }) }
    return { ok: true, status: 200, json: async () => ({ data: null }) }
  }) as unknown as typeof fetch
}

describe('ProposalInbox cross-check notices (A13)', () => {
  test('shows advances in plain Vietnamese with the day and the quantity, not the raw milli value', async () => {
    respondWith([advanceNotice])
    render(<ProposalInbox role="officer" />)
    expect(await screen.findByText('Ứng vật tư · 10/11/2026')).toBeInTheDocument()
    expect(screen.getByText('Số lượng ứng: 2,5 (theo đơn vị của vật tư)')).toBeInTheDocument()
    expect(screen.queryByText(/quantity_milli|2500/)).not.toBeInTheDocument()
  })

  test('shows tickets with the parcel code, the net kg, the day and the household', async () => {
    respondWith([ticketNotice])
    render(<ProposalInbox role="manager" />)
    expect(await screen.findByText('Phiếu cân · thửa TC-A1')).toBeInTheDocument()
    expect(screen.getByText('Khối lượng: 705 kg')).toBeInTheDocument()
    expect(screen.getByText('Hộ: hh-1')).toBeInTheDocument()
    expect(screen.getByText(/Ngày cân: 20\/11\/2026/)).toBeInTheDocument()
  })

  test('the officer gets the household page for an advance; a ticket notice has no officer screen to link to', async () => {
    respondWith([advanceNotice, ticketNotice])
    render(<ProposalInbox role="officer" />)
    expect(await screen.findByRole('link', { name: 'Mở hồ sơ hộ' })).toHaveAttribute('href', '/officer/households/hh-1')
    expect(screen.queryByRole('link', { name: 'Mở phiếu cân' })).not.toBeInTheDocument()
  })

  test('the manager gets the inputs page for an advance and the leaf tickets page for an over-norm weighing', async () => {
    respondWith([advanceNotice, ticketNotice])
    render(<ProposalInbox role="manager" />)
    expect(await screen.findByRole('link', { name: 'Mở vật tư ứng' })).toHaveAttribute('href', '/manager/inputs')
    expect(screen.getByRole('link', { name: 'Mở phiếu cân' })).toHaveAttribute('href', '/manager/leaf-tickets')
  })

  test('an officer sees the decision button on a cross-check notice when the server says canDecide', async () => {
    respondWith([advanceNotice])
    render(<ProposalInbox role="officer" />)
    expect(await screen.findByRole('button', { name: 'Duyệt' })).toBeInTheDocument()
  })
})
