// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { fireEvent, render, screen, within } from '@testing-library/react'
import { NoticesAndWeather, RainAlert } from './NoticesAndWeather'
import { PendingJournals } from './PendingJournals'

const mockRefresh = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mockRefresh }) }))

const originalFetch = global.fetch
afterEach(() => {
  global.fetch = originalFetch
  jest.clearAllMocks()
})

const days = Array.from({ length: 6 }, (_, index) => ({
  date: `2026-11-${20 + index}`, code: 2, min: 15, max: 25, rainMm: index, rainChance: index === 1 ? 75 : 10,
}))

it('shows dated notices, live weather readings, five forecast dates and the rain alert', async () => {
  const notices = Array.from({ length: 4 }, (_, i) => ({
    id: String(i), title: `Thông báo ${i}`, detail: `Chi tiết ${i}`, created_at: '2026-11-20T12:00:00Z', tone: 'amber',
  }))
  global.fetch = jest.fn(async (url) => ({
    ok: true, json: async () => url === '/api/weather/live'
      ? { area: 'Tân Cương', data: [{ weather: { current: { humidity: 0, windSpeed: 8 }, daily: days } }] }
      : { data: { notifications: notices } },
  })) as jest.Mock
  render(<><NoticesAndWeather /><RainAlert /></>)
  const news = within(screen.getByRole('region', { name: 'Bản tin & thông báo' }))
  expect(await news.findAllByRole('listitem')).toHaveLength(4)
  expect(news.getByText('Chi tiết 3')).toBeVisible()
  expect(news.getAllByText('20/11/2026')).toHaveLength(4)
  expect(news.getByRole('link', { name: 'Xem tất cả' })).toHaveAttribute('href', '/manager/notifications')

  const weather = within(screen.getByRole('region', { name: 'Thời tiết vùng trồng' }))
  expect(weather.getByText('Tân Cương')).toBeVisible()
  expect(weather.getByText('0%')).toBeVisible()
  expect(weather.getByText('8 km/h')).toBeVisible()
  expect(weather.getByText('0 mm')).toBeVisible()
  expect(weather.getByRole('link', { name: 'Chi tiết' })).toHaveAttribute('href', '/manager/bulletin')
  fireEvent.click(weather.getByText('Dự báo các ngày tới'))
  expect(weather.getAllByText('15–25°C')).toHaveLength(5)
  expect(weather.getByText('4 mm')).toBeVisible()
  expect(weather.queryByText('5 mm')).toBeNull()
  expect(screen.getByRole('status')).toHaveTextContent('75%')
})

it.each([
  { ok: true, notice: 'Chưa có thông báo', weather: 'Chưa có dự báo thời tiết' },
  { ok: false, notice: 'Chưa tải được thông báo', weather: 'Chưa lấy được dự báo thời tiết' },
])(
  'distinguishes pending, empty and unavailable responses (ok=$ok)', async ({ ok, notice, weather }) => {
    global.fetch = jest.fn(async () => ({ ok, json: async () => ({ data: [] }) })) as jest.Mock
    render(<NoticesAndWeather />)
    expect(screen.getByText('Đang tải thông báo…')).toHaveAttribute('role', 'status')
    expect(screen.getByText('Đang tải thời tiết…')).toHaveAttribute('role', 'status')
    expect(screen.queryByText(weather)).toBeNull()
    expect(await screen.findByText(notice)).toBeVisible()
    expect(await screen.findByText(weather)).toBeVisible()
    expect(screen.queryByText('0 mm')).toBeNull()
  },
)

it('shows dashes for missing readings and retains a measured zero', async () => {
  const daily = [{ ...days[0], rainMm: undefined }, { ...days[1], rainMm: null }, { ...days[2], rainMm: 0 }]
  global.fetch = jest.fn(async (url) => ({
    ok: true, json: async () => url === '/api/weather/live' ? { data: [{ weather: { daily } }] } : { data: {} },
  })) as jest.Mock
  render(<NoticesAndWeather />)
  const weather = within(screen.getByRole('region', { name: 'Thời tiết vùng trồng' }))
  fireEvent.click(await weather.findByText('Dự báo các ngày tới'))
  expect(weather.getAllByText('—')).toHaveLength(4)
  expect(weather.getAllByText('0 mm')).toHaveLength(1)
})

const rows = ['first', 'second'].map((id) => ({
  id, parcel: id, household: 'Hoàng Văn Tâm', activity: 'Phun thuốc', material: '—', date: '26/11/2026',
}))

it('preserves row selection, retry, batch payload, feedback and links', async () => {
  global.fetch = jest.fn()
    .mockResolvedValueOnce({ ok: false })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ data: { approved_count: 2 } }) })
  render(<PendingJournals rows={rows} />)
  const panel = within(screen.getByRole('region', { name: 'Nhật ký chờ duyệt' }))
  const approve = panel.getByRole('button', { name: 'Duyệt mục đã chọn' })
  expect(approve).toBeDisabled()
  expect(panel.getByRole('link', { name: 'Xem tất cả' })).toHaveAttribute('href', '/manager/journal-approve')
  expect(panel.getAllByRole('link', { name: 'Xử lý' })).toHaveLength(2)
  fireEvent.click(panel.getByRole('checkbox', { name: 'Chọn nhật ký 2' }))
  fireEvent.click(approve)
  expect(approve).toBeDisabled()
  expect(panel.getByRole('checkbox', { name: 'Chọn tất cả' })).toBeDisabled()
  expect(panel.getByRole('checkbox', { name: 'Chọn nhật ký 2' })).toBeDisabled()
  expect(await panel.findByText('Không duyệt được. Hãy thử lại.')).toBeVisible()
  expect(global.fetch).toHaveBeenLastCalledWith('/api/journal/batch-approve', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ entry_ids: ['second'] }),
  }))
  expect(panel.getByRole('checkbox', { name: 'Chọn nhật ký 2' })).toBeChecked()
  fireEvent.click(panel.getByRole('checkbox', { name: 'Chọn tất cả' }))
  fireEvent.click(approve)
  expect(await panel.findByText('Đã duyệt 2 nhật ký.')).toBeVisible()
  expect(global.fetch).toHaveBeenLastCalledWith('/api/journal/batch-approve', expect.objectContaining({
    body: JSON.stringify({ entry_ids: ['first', 'second'] }),
  }))
  expect(approve).toBeDisabled()
  expect(mockRefresh).toHaveBeenCalledTimes(1)
})

it('keeps the journals link and empty state when no approvals are waiting', () => {
  render(<PendingJournals rows={[]} />)
  expect(screen.getByText('Không có nhật ký chờ duyệt')).toBeVisible()
  expect(screen.getByRole('link', { name: 'Xem tất cả' })).toHaveAttribute('href', '/manager/journal-approve')
  expect(screen.queryByRole('checkbox')).toBeNull()
})

it('removes vanished IDs from selection and submits only rows still shown after a refresh', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ data: { approved_count: 1 } }) })
  const { rerender } = render(<PendingJournals rows={rows} />)
  fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn tất cả' }))
  rerender(<PendingJournals rows={[rows[1]]} />)
  expect(screen.getByRole('checkbox', { name: 'Chọn tất cả' })).toBeChecked()
  fireEvent.click(screen.getByRole('button', { name: 'Duyệt mục đã chọn (1)' }))
  expect(await screen.findByText('Đã duyệt 1 nhật ký.')).toBeVisible()
  expect(global.fetch).toHaveBeenCalledWith('/api/journal/batch-approve', expect.objectContaining({
    body: JSON.stringify({ entry_ids: ['second'] }),
  }))

  fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn tất cả' }))
  rerender(<PendingJournals rows={[]} />)
  rerender(<PendingJournals rows={rows} />)
  expect(screen.getByRole('button', { name: 'Duyệt mục đã chọn' })).toBeDisabled()
})
