// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { SWRConfig } from 'swr'
import type { HarvestEvent } from '@/domain/farm/entities/HarvestEvent'
import { HarvestCalendar } from './HarvestCalendar'

const today = new Date()
const nextDay = new Date(today)
nextDay.setDate(today.getDate() + 1)
const cycle: HarvestEvent = {
  cycleId: 'cycle-1', parcelId: 'parcel-1', parcelName: 'TC-A1', householdName: 'Hoàng Văn Tâm',
  cropType: 'Chè Trung du', estimatedYieldKg: 32, estimatedHarvestDate: today.toISOString(),
  safeHarvestDate: nextDay.toISOString(), status: 'DANGER', parcelStatus: 'TENDING', canApprove: false,
  treatment: { activity: 'SPRAYING', product: 'BVTV', date: today.toISOString(), withdrawalDays: 1 },
}
const response = (data: unknown, status = 200) => ({ ok: status === 200, status, json: async () => ({ data }) })
const originalFetch = global.fetch
const load = jest.fn()

function open(role: 'MANAGER' | 'FARMER' | 'OFFICER' = 'MANAGER') {
  render(<SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false, dedupingInterval: 0 }}>
    <HarvestCalendar userRole={role} />
  </SWRConfig>)
}

beforeEach(() => { global.fetch = load.mockReset() })
afterAll(() => { global.fetch = originalFetch })


test('manager distinguishes pending, failed and empty requests independently', async () => {
  let finishList!: (value: ReturnType<typeof response>) => void
  let failMonth!: (value: ReturnType<typeof response>) => void
  load.mockImplementation((url: string) => new Promise(resolve => {
    if (url.endsWith('unscheduled')) finishList = resolve
    else failMonth = resolve
  }))
  open()
  const list = within(screen.getByRole('region', { name: 'Chưa xếp lịch' }))
  expect(screen.queryByText('Ngày này chưa có lịch thu hoạch.')).toBeNull()
  expect(screen.queryByText('0')).toBeNull()
  expect(list.queryByText('0 thửa')).toBeNull()
  finishList(response([]))
  expect(await list.findByText('0 thửa')).toBeInTheDocument()
  failMonth(response(null, 503))
  expect(await screen.findByRole('alert')).toHaveTextContent(/lịch thu hái/i)
  expect(screen.queryByText('Ngày này chưa có lịch thu hoạch.')).toBeNull()
  expect(list.getByText('Thửa nào cũng đã có lịch.')).toBeInTheDocument()
})

test('manager sees real monthly metrics and both safety statuses on a blocked day', async () => {
  load.mockImplementation(async (url: string) => {
    if (url.endsWith('unscheduled')) return response(null, 500)
    if (url.endsWith('weighing-summary')) return response({ ticket_net_kg: 41, journal_fresh_leaf_kg: 40 })
    return response([cycle, { ...cycle, cycleId: 'cycle-2', harvestedAt: today.toISOString() }])
  })
  open()
  const detail = within(screen.getByRole('region', { name: 'Chi tiết ngày' }))
  expect(await detail.findByText('Hẹn hái khi còn cách ly')).toBeVisible()
  expect(detail.getByText('Cách ly')).toBeVisible()
  expect(detail.getByRole('button', { name: 'Nghiệm thu đạt cách ly' })).toBeDisabled()
  for (const [label, count] of [['Lứa trong tháng', '2'], ['Thửa cách ly', '1'], ['Lứa đã hái', '1']]) {
    expect(screen.getByText(label).parentElement?.querySelector('dd')).toHaveTextContent(count)
  }
  expect(within(screen.getByRole('region', { name: 'Chưa xếp lịch' })).getByRole('alert')).toBeVisible()
  fireEvent.click(detail.getByRole('button', { name: /TC-A1 Đã hái/ }))
  expect(detail.queryByRole('button', { name: 'Đổi ngày' })).toBeNull()
  expect(await detail.findByText('Cân thực tế 41 kg / Nhật ký 40 kg')).toBeVisible()
})

test('add entries prefill only the requested field, show save errors and retry the same assignment', async () => {
  let saved = false
  let attempts = 0
  load.mockImplementation(async (url: string, options?: RequestInit) => {
    if (options?.method === 'PATCH') {
      saved = ++attempts === 2
      return response(null, saved ? 200 : 503)
    }
    return response(url.endsWith('unscheduled') && !saved ? [cycle] : [])
  })
  open()
  const queueButton = await screen.findByRole('button', { name: 'Xếp lịch cho TC-A1' })
  queueButton.focus()
  fireEvent.click(queueButton)
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByRole('combobox')).toHaveValue('cycle-1')
  expect(dialog.getByLabelText('Ngày dự kiến thu hoạch')).toHaveValue('')
  fireEvent.keyDown(dialog.getByRole('combobox'), { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  await waitFor(() => expect(queueButton).toHaveFocus())
  fireEvent.click(screen.getByRole('button', { name: /cho ngày này/ }))
  const form = within(screen.getByRole('dialog'))
  expect(form.getByRole('combobox')).toHaveValue('')
  const date = form.getByLabelText('Ngày dự kiến thu hoạch') as HTMLInputElement
  expect(date.value).toBe(today.toLocaleDateString('sv-SE'))
  fireEvent.change(form.getByRole('combobox'), { target: { value: 'cycle-1' } })
  fireEvent.click(form.getByRole('button', { name: 'Lưu lịch' }))
  expect(await form.findByRole('alert')).toBeVisible()
  fireEvent.click(form.getByRole('button', { name: 'Lưu lịch' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(load).toHaveBeenCalledWith('/api/schedule/harvest/cycle-1', expect.objectContaining({
    method: 'PATCH', body: JSON.stringify({ estimated_harvest_date: new Date(date.value).toISOString() }),
  }))
  expect(await screen.findByText('Thửa nào cũng đã có lịch.')).toBeVisible()
})

test.each(['FARMER', 'OFFICER'] as const)('%s keeps the existing role-specific controls and queries', async role => {
  load.mockResolvedValue(response([cycle]))
  open(role)
  const detail = within(screen.getByRole('region', { name: 'Chi tiết ngày' }))
  expect(await detail.findByText('Cách ly')).toBeVisible()
  expect(!!detail.queryByRole('button', { name: 'Nghiệm thu đạt cách ly' })).toBe(role === 'OFFICER')
  expect(screen.queryByRole('region', { name: 'Chưa xếp lịch' })).toBeNull()
  expect(screen.queryByRole('button', { name: /Thêm|Đổi ngày/ })).toBeNull()
  expect(load).not.toHaveBeenCalledWith('/api/schedule/unscheduled')
})
