// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { auth } from '@/auth'
import AccountantAiInboxPage from '@/app/accountant/ai/page'
import { baseRoute, makeItem, mockApi, ok } from '../../components/proposal.fixture'

jest.mock('@/auth', () => ({ auth: jest.fn() }))
jest.mock('next/navigation', () => ({ redirect: jest.fn() }))
jest.mock('@/lib/api/tenant', () => ({ requireTenant: jest.fn().mockResolvedValue({ htxCode: 'TC' }) }))
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))
jest.mock('@/lib/api/redirect-to-login', () => ({ redirectToLogin: jest.fn() }))

const labels = {
  household_name: 'Hộ Lan',
  season_code: '2026-1',
  sales_vnd: '20.000.000',
  principal_vnd: '5.000.000',
  advances_vnd: '1.200.000',
  interest_vnd: '300.000',
  service_fee_vnd: '400.000',
  net_vnd: '14.300.000',
  as_of: '30/11/2026',
}

const settlement = (over: Record<string, string> = {}) =>
  makeItem({
    id: 's1',
    kind: 'app.coop-ledger.settlement.issue',
    titleVi: 'Phát hành quyết toán vụ',
    risk: 'high',
    money: true,
    editableFields: ['service_fee_vnd'],
    payload: { household_id: 'h1', season_code: '2026-1', service_fee_vnd: 400000, as_of: '2026-11-30', _labels: { ...labels, ...over } },
    evidence: {
      rows: [
        { table: 'ledger_postings', id: 'p1', sha256: 'a', values: { reference: 'PB-0001' } },
        { table: 'documents', id: 'd1', sha256: 'b', values: { reference: 'CT-77' } },
      ],
      sha256: 'x',
    },
  })

beforeEach(() => {
  jest.clearAllMocks()
  ;(auth as jest.Mock).mockResolvedValue({ user: { id: 'u1', role: 'accountant', htxCode: 'TC' } })
})

describe('accountant inbox money cards', () => {
  test('settlement shows the figures, season and date from the labels', async () => {
    mockApi((url) => baseRoute(url, [settlement()]) ?? ok(null))
    render(await AccountantAiInboxPage({}))
    const figures = await screen.findByRole('group', { name: 'Số liệu quyết toán' })
    const f = within(figures)
    expect(f.getByText('Tiền bán').nextSibling).toHaveTextContent('20.000.000 đ')
    expect(f.getByText('Nợ gốc').nextSibling).toHaveTextContent('5.000.000 đ')
    expect(f.getByText(/trong đó tạm ứng 1\.200\.000 đ/)).toBeInTheDocument()
    expect(f.getByText('Lãi').nextSibling).toHaveTextContent('300.000 đ')
    expect(f.getByText('Phí dịch vụ').nextSibling).toHaveTextContent('400.000 đ')
    expect(f.getByText('Thực lĩnh').nextSibling).toHaveTextContent('14.300.000 đ')
    expect(f.getByText('Vụ').nextSibling).toHaveTextContent('2026-1')
    expect(screen.getByText('Số liệu tính đến 30/11/2026')).toBeInTheDocument()
    expect(screen.queryByText('Thành viên còn nợ')).not.toBeInTheDocument()
  })

  test('a negative net is a warning', async () => {
    mockApi((url) => baseRoute(url, [settlement({ net_vnd: '-2.500.000' })]) ?? ok(null))
    render(await AccountantAiInboxPage({}))
    expect(await screen.findByText('Thành viên còn nợ')).toBeInTheDocument()
    expect(screen.getByText('Thực lĩnh').nextSibling).toHaveTextContent('-2.500.000 đ')
  })

  test('the evidence list names the postings and documents and scrolls', async () => {
    mockApi((url) => baseRoute(url, [settlement()]) ?? ok(null))
    render(await AccountantAiInboxPage({}))
    const list = await screen.findByRole('list', { name: 'Bút toán và chứng từ' })
    expect(within(list).getByText(/PB-0001/)).toBeInTheDocument()
    expect(within(list).getByText(/CT-77/)).toBeInTheDocument()
  })

  test('evidence_refs replaces the generic rows, one row per ref with its kind', async () => {
    const refs = ['ticket:123:confirmed', 'ticket:5:voided', 'lighting:7:advanced', 'delivery:9:confirmed', 'repayment:4', 'manual-77', '… và 12 chứng từ khác'].join('\n')
    mockApi((url) => baseRoute(url, [settlement({ evidence_refs: refs })]) ?? ok(null))
    render(await AccountantAiInboxPage({}))
    const rows = within(await screen.findByRole('list', { name: 'Bút toán và chứng từ' })).getAllByRole('listitem')
    expect(rows.map((r) => r.textContent)).toEqual([
      'Phiếu cân 123', 'Huỷ phiếu cân 5', 'Tạm ứng điện 7', 'Giải ngân vật tư 9', 'Trả nợ 4', 'Bút toán manual-77', '… và 12 chứng từ khác',
    ])
    expect(screen.queryByText(/PB-0001/)).not.toBeInTheDocument()
  })

  test('the fee edit goes with the approval', async () => {
    let body: unknown
    mockApi((url, init) => {
      if (init?.method === 'POST') {
        body = JSON.parse(String(init.body))
        return ok({ outcome: 'approved' })
      }
      return baseRoute(url, [settlement()]) ?? ok(null)
    })
    render(await AccountantAiInboxPage({}))
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa rồi duyệt' }))
    fireEvent.change(screen.getByLabelText('Phí dịch vụ (VND)'), { target: { value: '250000' } })
    // sales 20.000.000 − principal 5.000.000 − interest 300.000 − fee 250.000
    expect(screen.getByText('Thực lĩnh sau khi sửa phí').parentElement).toHaveTextContent('14.450.000 đ')
    fireEvent.change(screen.getByLabelText('Phí dịch vụ (VND)'), { target: { value: '15000000' } })
    expect(screen.getByText('Thực lĩnh sau khi sửa phí').parentElement).toHaveTextContent('-300.000 đ')
    fireEvent.change(screen.getByLabelText('Phí dịch vụ (VND)'), { target: { value: '250000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Duyệt bản đã sửa' }))
    await waitFor(() => expect(body).toEqual({ decision: 'approve', edited_payload: { service_fee_vnd: '250000' } }))
    expect(screen.queryByLabelText('Số tiền gốc (VND)')).not.toBeInTheDocument()
  })

  test.each([
    ['app.coop-finance.loan.remind', 'Nhắc thu hồi nợ'],
    ['app.coop-finance.loan.hold', 'Tạm dừng giao vật tư trả chậm'],
  ])('%s shows the outstanding amount, due date and signal', async (kind, title) => {
    const item = makeItem({
      id: 'l1',
      kind,
      titleVi: title,
      money: true,
      reasonVi: 'Quá hạn 12 ngày.',
      payload: { contract_id: 'c'.repeat(36), _labels: { household_name: 'Hộ Lan', season_code: '2026-1', outstanding_vnd: '3.500.000', due_on: '15/11/2026' } },
    })
    mockApi((url) => baseRoute(url, [item]) ?? ok(null))
    render(await AccountantAiInboxPage({}))
    const f = within(await screen.findByRole('group', { name: 'Khoản vay' }))
    expect(f.getByText('Còn nợ').nextSibling).toHaveTextContent('3.500.000 đ')
    expect(f.getByText('Hạn trả').nextSibling).toHaveTextContent('15/11/2026')
    expect(f.getByText('Tín hiệu').nextSibling).toHaveTextContent('Quá hạn 12 ngày.')
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  })

  test('?proposal= opens and scrolls to that proposal', async () => {
    const scroll = jest.fn()
    window.HTMLElement.prototype.scrollIntoView = scroll
    const other = makeItem({ id: 'o1', titleVi: 'Việc khác', money: true })
    mockApi((url) => {
      if (url.startsWith('/api/agent/proposals/s1')) return ok(settlement())
      return baseRoute(url, [other, settlement()]) ?? ok(null)
    })
    render(await AccountantAiInboxPage({ searchParams: { proposal: 's1' } }))
    await screen.findByRole('group', { name: 'Số liệu quyết toán' })
    await waitFor(() => expect(scroll).toHaveBeenCalled())
    expect(document.getElementById('proposal-s1')?.className).toMatch(/focused/)
  })
})
