// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import ManagerLeafTicketsPage from '@/app/manager/leaf-tickets/page'
import AccountantLeafTicketsPage from '@/app/accountant/leaf-tickets/page'

const ticket = {
  id: 't1', ticket_no: 'HTX-PC-20261128-001', household_id: 'h1', household_name: 'Nguyễn Văn A', parcel_id: 'p1', parcel_code: 'T-01',
  cycle_id: null, grade_id: 'g1', grade_name: 'Loại 1', weighed_at: '2026-11-28T03:00:00Z', gross_kg: 100, deduction_pct: 5,
  net_kg: 95, price_vnd_per_kg: 13000, amount_vnd: '1235000', status: 'VALID', void_reason: null, settlement_id: null,
}
const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => data })

function ticketPage(number: string, cursor: string | null = null) {
  return { data: [{ ...ticket, id: number, ticket_no: number }], next_cursor: cursor, totals: { net_kg: 95, amount_vnd: '1235000' } }
}

function pendingPage() {
  let resolve!: (page: ReturnType<typeof ticketPage>) => void
  let reject!: (error: Error) => void
  const promise = new Promise<ReturnType<typeof ticketPage>>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

let urls: string[]
let listBody: (url: string) => unknown

beforeEach(() => {
  urls = []
  listBody = () => ({ data: [ticket], next_cursor: null, totals: { net_kg: 95, amount_vnd: '1235000' } })
  global.fetch = jest.fn(async (url: string) => {
    urls.push(url)
    if (url.startsWith('/api/leaf-tickets/mine')) return ok({ data: [ticket] })
    if (url.startsWith('/api/leaf-tickets?')) return ok(listBody(url))
    return { ok: false, status: 500, json: async () => ({}) }
  }) as unknown as typeof fetch
})

describe('manager and accountant ticket lists', () => {
  test('the manager page lists tickets with totals, and "Tải thêm" appends the next page', async () => {
    listBody = url => url.includes('cursor=c1')
      ? { data: [{ ...ticket, id: 't2', ticket_no: 'HTX-PC-20261128-002' }], next_cursor: null, totals: { net_kg: 95, amount_vnd: '1235000' } }
      : { data: [ticket], next_cursor: 'c1', totals: { net_kg: 95, amount_vnd: '1235000' } }
    render(<ManagerLeafTicketsPage />)
    expect(await screen.findByText('HTX-PC-20261128-001')).toBeInTheDocument()
    expect(screen.getByText('Tổng kg tịnh').closest('dl')).toHaveTextContent('95,0 kg')
    fireEvent.click(screen.getByRole('button', { name: 'Tải thêm' }))
    expect(await screen.findByText('HTX-PC-20261128-002')).toBeInTheDocument()
    expect(urls.some(u => u.includes('cursor=c1'))).toBe(true)
  })

  test('returning to the same filter ignores late results and errors from earlier loads', async () => {
    const initial = pendingPage()
    const voided = pendingPage()
    listBody = jest.fn().mockReturnValueOnce(initial.promise).mockReturnValueOnce(voided.promise).mockReturnValue(ticketPage('CURRENT'))
    render(<AccountantLeafTicketsPage />)
    const status = screen.getByLabelText('Trạng thái')
    fireEvent.change(status, { target: { value: 'VOIDED' } })
    fireEvent.change(status, { target: { value: '' } })
    await screen.findByText('CURRENT')
    await act(async () => {
      initial.resolve(ticketPage('OBSOLETE', 'old-cursor'))
      voided.reject(new Error('late failure'))
    })
    expect(screen.getByText('CURRENT')).toBeVisible()
    expect(screen.queryByText('OBSOLETE')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Tải thêm' })).not.toBeInTheDocument()
  })

  test.each(['success', 'failure'])('late pagination %s cannot finish the new filter’s pending page', async outcome => {
    const oldMore = pendingPage()
    const filtered = pendingPage()
    const newMore = pendingPage()
    listBody = jest.fn()
      .mockReturnValueOnce(ticketPage('OLD', 'c1')).mockReturnValueOnce(oldMore.promise)
      .mockReturnValueOnce(filtered.promise).mockReturnValueOnce(newMore.promise)
      .mockReturnValueOnce(ticketPage('CURRENT-2'))
    render(<ManagerLeafTicketsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Tải thêm' }))
    fireEvent.change(screen.getByLabelText('Trạng thái'), { target: { value: 'VALID' } })
    expect(screen.queryByText('OLD')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Đang tải phiếu cân')
    await act(async () => filtered.resolve(ticketPage('CURRENT-1', 'c2')))
    const more = screen.getByRole('button', { name: 'Tải thêm' })
    fireEvent.click(more)
    await act(async () => {
      if (outcome === 'success') oldMore.resolve(ticketPage('OLD-2'))
      else oldMore.reject(new Error('old page failed'))
    })
    expect(screen.getByRole('status')).toHaveTextContent('Đang tải thêm')
    expect(more).toBeDisabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText('OLD-2')).not.toBeInTheDocument()
    await act(async () => newMore.reject(new Error('current page failed')))
    expect(screen.getByRole('alert')).toHaveTextContent('Không thể tải dữ liệu')
    expect(screen.getByText('CURRENT-1')).toBeVisible()
    fireEvent.click(more)
    expect(await screen.findByText('CURRENT-2')).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(urls.slice(-2)).toEqual(Array(2).fill('/api/leaf-tickets?status=VALID&cursor=c2'))
  })

  test('the accountant page shows the empty state for no tickets', async () => {
    listBody = () => ({ data: [], next_cursor: null, totals: { net_kg: 0, amount_vnd: '0' } })
    render(<AccountantLeafTicketsPage />)
    expect(await screen.findByText('Không có phiếu nào theo bộ lọc này.')).toBeInTheDocument()
  })

  test('a status filter and a date filter go into the query; CSV needs a date', async () => {
    render(<ManagerLeafTicketsPage />)
    await screen.findByText('HTX-PC-20261128-001')
    expect(screen.getByText('Chọn ngày để tải CSV.')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Trạng thái'), { target: { value: 'VOIDED' } })
    await waitFor(() => expect(urls.some(u => u.includes('status=VOIDED'))).toBe(true))
    fireEvent.change(screen.getByLabelText('Ngày'), { target: { value: '2026-11-28' } })
    await waitFor(() => expect(urls.some(u => u.includes('date=2026-11-28'))).toBe(true))
    expect(screen.getByRole('link', { name: 'Tải CSV của ngày đã chọn' })).toHaveAttribute('href', '/api/leaf-tickets/export.csv?from=2026-11-28&to=2026-11-28')
  })

  test('a failed list load shows the error', async () => {
    global.fetch = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })) as unknown as typeof fetch
    render(<AccountantLeafTicketsPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Không thể tải dữ liệu')
  })
})
