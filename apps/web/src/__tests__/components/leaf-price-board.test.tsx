// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { LeafPriceBoard } from '@/components/features/weighing/LeafPriceBoard'
import { LeafPricesPanel } from '@/components/features/weighing/LeafPricesPanel'

const grade = { id: 'g1', name: 'Loại 1', sort_order: 0, active: true }
const todayUnpublished = { date: '2026-11-28', published_at: null, prices: [
  { grade_id: 'g1', grade_name: 'Loại 1', price_vnd_per_kg: null, yesterday_vnd_per_kg: 14000, prior_date: '2026-11-27' },
  { grade_id: 'g2', grade_name: 'Loại 2', price_vnd_per_kg: 18000, yesterday_vnd_per_kg: 17000, prior_date: '2026-11-25' },
] }

let calls: { url: string; method: string; body: any }[]
let gradeResponse: () => { ok: boolean; status: number; json: () => Promise<unknown> }

beforeEach(() => {
  calls = []
  gradeResponse = () => ({ ok: true, status: 200, json: async () => ({ data: { ...grade } }) })
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ url, method, body })
    if (url === '/api/leaf-prices/today' && method === 'GET') return { ok: true, status: 200, json: async () => ({ data: todayUnpublished }) }
    if (url === '/api/leaf-prices/today' && method === 'PUT') {
      const prices = todayUnpublished.prices.map(row => ({
        ...row, ...body.prices.find((p: { grade_id: string }) => p.grade_id === row.grade_id),
      }))
      return { ok: true, status: 200, json: async () => ({ data: { ...todayUnpublished, prices, published_at: '2026-11-28T07:05:00Z' } }) }
    }
    if (url === '/api/leaf-grades' && method === 'GET') return { ok: true, status: 200, json: async () => ({ data: [grade] }) }
    if (url.startsWith('/api/leaf-grades')) return gradeResponse()
    return { ok: false, status: 404, json: async () => ({}) }
  }) as unknown as typeof fetch
})

const puts = (url: string) => calls.filter(c => c.url === url && c.method === 'PUT')

test('the price box starts from yesterday when today is not published', async () => {
  render(<LeafPricesPanel />)
  expect(await screen.findByLabelText(/Giá hôm nay/)).toHaveValue(14000)
  expect(screen.getByText('Hôm qua: 14.000 đ/kg')).toBeInTheDocument()
})

test('a single click publishes every grade price and shows the time', async () => {
  render(<LeafPricesPanel />)
  await screen.findByLabelText(/Giá hôm nay/)
  fireEvent.click(screen.getByRole('button', { name: 'Công bố giá hôm nay' }))
  expect(await screen.findByText(/Đã công bố lúc 14:05/)).toBeInTheDocument()
  expect(puts('/api/leaf-prices/today')).toHaveLength(1)
  expect(puts('/api/leaf-prices/today')[0].body).toEqual({ prices: [
    { grade_id: 'g1', price_vnd_per_kg: 14000 },
    { grade_id: 'g2', price_vnd_per_kg: 18000 },
  ] })
})

test('switching grades keeps both drafts and publishes them together', async () => {
  render(<LeafPricesPanel />)
  const board = within(await screen.findByRole('region', { name: 'Biểu thu mua hôm nay' }))
  const select = board.getByRole('combobox', { name: 'Loại chè' })
  const input = board.getByRole('spinbutton', { name: 'Giá hôm nay (đ/kg)' })
  expect(board.getByText('Giá áp dụng từ: Hôm nay', { selector: 'footer > p:first-child' })).toBeVisible()
  expect(select).toHaveValue('g1')
  fireEvent.change(input, { target: { value: '15000' } })
  fireEvent.change(select, { target: { value: 'g2' } })
  expect(input).toHaveValue(18000)
  expect(input.closest('label')?.parentElement?.querySelector('small')).toHaveTextContent('Kỳ trước 25/11: 17.000 đ/kg')
  fireEvent.change(input, { target: { value: '19000' } })
  fireEvent.change(select, { target: { value: 'g1' } })
  expect(input).toHaveValue(15000)
  fireEvent.click(screen.getByRole('button', { name: 'Công bố giá hôm nay' }))
  await waitFor(() => expect(puts('/api/leaf-prices/today')).toHaveLength(1))
  expect(puts('/api/leaf-prices/today')[0].body).toEqual({ prices: [
    { grade_id: 'g1', price_vnd_per_kg: 15000 },
    { grade_id: 'g2', price_vnd_per_kg: 19000 },
  ] })
  expect(await screen.findByText(/Đã công bố lúc 14:05/)).toBeInTheDocument()
})

test('a late response from an earlier load cannot reset a grade draft', async () => {
  let finishEarlierLoad!: () => void
  ;(global.fetch as jest.Mock).mockImplementationOnce(() => new Promise(resolve => {
    finishEarlierLoad = () => resolve({ ok: true, json: async () => ({ data: todayUnpublished }) })
  }))
  const { rerender } = render(<LeafPriceBoard revision={0} />)
  rerender(<LeafPriceBoard revision={1} />)
  const input = await screen.findByRole('spinbutton', { name: 'Giá hôm nay (đ/kg)' })
  fireEvent.change(input, { target: { value: '15000' } })
  await act(async () => finishEarlierLoad())
  expect(input).toHaveValue(15000)
})

test('an empty or zero price stops publishing before any request', async () => {
  render(<LeafPricesPanel />)
  const input = await screen.findByLabelText(/Giá hôm nay/)
  const board = within(screen.getByRole('region', { name: 'Biểu thu mua hôm nay' }))
  const select = board.getByRole('combobox', { name: 'Loại chè' })
  fireEvent.change(input, { target: { value: '' } })
  fireEvent.change(select, { target: { value: 'g2' } })
  fireEvent.change(input, { target: { value: '10000001' } })
  fireEvent.click(screen.getByRole('button', { name: 'Công bố giá hôm nay' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Nhập giá hợp lệ')
  expect(select).toHaveValue('g1')
  expect(input).toHaveFocus()
  expect(input).toHaveValue(null)
  fireEvent.change(input, { target: { value: '0' } })
  fireEvent.click(screen.getByRole('button', { name: 'Công bố giá hôm nay' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Loại 1')
  fireEvent.change(input, { target: { value: '1' } })
  fireEvent.click(screen.getByRole('button', { name: 'Công bố giá hôm nay' }))
  expect(select).toHaveValue('g2')
  expect(screen.getByRole('alert')).toHaveTextContent('Loại 2')
  expect(puts('/api/leaf-prices/today')).toHaveLength(0)
})

async function openGradeManagement() {
  render(<LeafPricesPanel />)
  await screen.findByLabelText(/Giá hôm nay/)
  fireEvent.click(screen.getByText('Quản lý phẩm cấp búp', { selector: 'summary' }))
}

test('a grade can be added', async () => {
  await openGradeManagement()
  fireEvent.change(screen.getByLabelText('Tên phẩm cấp mới'), { target: { value: 'Loại 4' } })
  fireEvent.click(screen.getByRole('button', { name: 'Thêm phẩm cấp' }))
  await waitFor(() => expect(calls.some(c => c.url === '/api/leaf-grades' && c.method === 'POST')).toBe(true))
  expect(calls.find(c => c.method === 'POST')?.body).toEqual({ name: 'Loại 4' })
})

test('a grade can be renamed', async () => {
  await openGradeManagement()
  fireEvent.click(screen.getByRole('button', { name: 'Đổi tên Loại 1' }))
  fireEvent.change(screen.getByLabelText('Tên phẩm cấp'), { target: { value: 'Loại 2' } })
  fireEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(puts('/api/leaf-grades/g1')).toHaveLength(1))
  expect(puts('/api/leaf-grades/g1')[0].body).toEqual({ name: 'Loại 2' })
})

test('a grade can be hidden and shown again', async () => {
  await openGradeManagement()
  fireEvent.click(screen.getByRole('button', { name: 'Ẩn Loại 1' }))
  await waitFor(() => expect(puts('/api/leaf-grades/g1')).toHaveLength(1))
  expect(puts('/api/leaf-grades/g1')[0].body).toEqual({ active: false })
})
