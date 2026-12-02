// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { auth } from '@/auth'
import { redirect } from 'next/navigation'
import AccountantAiInboxPage from '@/app/accountant/ai/page'
import { baseRoute, makeItem, mockApi, ok } from '../../components/proposal.fixture'

jest.mock('@/auth', () => ({ auth: jest.fn() }))
jest.mock('next/navigation', () => ({ redirect: jest.fn() }))
jest.mock('@/lib/api/tenant', () => ({ requireTenant: jest.fn().mockResolvedValue({ htxCode: 'TC' }) }))
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))
jest.mock('@/lib/api/redirect-to-login', () => ({ redirectToLogin: jest.fn() }))

const moneyItem = makeItem({
  id: 'p1',
  kind: 'app.ledger.settlement.draft',
  titleVi: 'Soạn quyết toán cho hộ Lan',
  risk: 'medium',
  money: true,
  editableFields: ['service_fee_vnd'],
  payload: { service_fee_vnd: '1000000' },
})

const asAccountant = () => (auth as jest.Mock).mockResolvedValue({ user: { id: 'u1', role: 'accountant', htxCode: 'TC' } })

beforeEach(() => {
  jest.clearAllMocks()
  asAccountant()
})

describe('accountant AI inbox', () => {
  test('sends other roles away', async () => {
    ;(auth as jest.Mock).mockResolvedValue({ user: { id: 'u1', role: 'manager' } })
    await AccountantAiInboxPage({})
    expect(redirect).toHaveBeenCalledWith('/unauthorized')
  })

  test('shows per-item decisions only: no batch, campaign, autopilot or settings', async () => {
    const fetchMock = mockApi((url) => baseRoute(url, [moneyItem]) ?? ok(null))
    render(await AccountantAiInboxPage({}))
    expect(await screen.findByText('Soạn quyết toán cho hộ Lan')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Đề xuất AI' })).toBeInTheDocument()
    expect(screen.getByText('Các việc có tiền do AI soạn sẵn. Mỗi việc cần anh/chị xem và duyệt riêng.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Duyệt' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Từ chối' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sửa rồi duyệt' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(screen.queryByText(/duyệt tất cả|Duyệt đã chọn/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/chiến dịch/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Cài đặt' })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([u]) => String(u).startsWith('/api/agent/campaigns'))).toBe(false)
  })

  test('the accountant can edit the service fee and approve', async () => {
    let body: unknown
    mockApi((url, init) => {
      if (init?.method === 'POST') {
        body = JSON.parse(String(init.body))
        return ok({ outcome: 'approved' })
      }
      return baseRoute(url, [moneyItem]) ?? ok(null)
    })
    render(await AccountantAiInboxPage({}))
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa rồi duyệt' }))
    fireEvent.change(screen.getByLabelText('Phí dịch vụ (VND)'), { target: { value: '1500000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Duyệt bản đã sửa' }))
    await waitFor(() => expect(body).toBeDefined())
    expect(JSON.stringify(body)).toContain('1500000')
  })

  test('empty state', async () => {
    mockApi((url) => baseRoute(url, []) ?? ok(null))
    render(await AccountantAiInboxPage({}))
    expect(await screen.findByText('Chưa có đề xuất nào cần duyệt')).toBeInTheDocument()
  })

  test('error state offers a retry', async () => {
    mockApi(() => ({ status: 500, body: {} }))
    render(await AccountantAiInboxPage({}))
    expect(await screen.findByRole('button', { name: 'Thử lại' })).toBeInTheDocument()
  })
})
