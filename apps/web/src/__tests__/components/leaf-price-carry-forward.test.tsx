// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { LeafPriceBoard, type TodayLeafPrices } from '@/components/features/weighing/LeafPriceBoard'
import { WeighingForm } from '@/components/features/weighing/WeighingForm'
import { fetchJson } from '@/lib/api/fetch-json'

jest.mock('@/lib/api/fetch-json', () => ({ fetchJson: jest.fn(), LOAD_FAILED_MESSAGE: 'Không thể tải dữ liệu.' }))

const CARRY_LABEL = 'Giữ nguyên giá kỳ trước cho hôm nay'

// Monday 2026-11-30 after an idle Sunday: Búp 1 has a price from Friday 27/11, Búp 2 never had one.
const idleMonday: TodayLeafPrices = {
  date: '2026-11-30',
  published_at: null,
  prices: [
    { grade_id: 'g1', grade_name: 'Búp 1', price_vnd_per_kg: null, yesterday_vnd_per_kg: 45000, prior_date: '2026-11-27' },
    { grade_id: 'g2', grade_name: 'Búp 2', price_vnd_per_kg: null, yesterday_vnd_per_kg: null, prior_date: null },
  ],
}

describe('LeafPriceBoard carry-forward', () => {
  let fetchMock: jest.Mock

  beforeEach(() => {
    ;(fetchJson as jest.Mock).mockResolvedValue({ data: idleMonday })
    fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: { ...idleMonday, published_at: '2026-11-30T01:00:00.000Z' } }),
    })
    global.fetch = fetchMock as unknown as typeof fetch
  })

  it('shows the prior date of the last price and offers the carry-forward button', async () => {
    render(<LeafPriceBoard revision={0} />)
    expect(await screen.findByText('Kỳ trước 27/11: 45.000 đ/kg')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: CARRY_LABEL })).toBeEnabled()
  })

  it('asks for confirmation, names the grade without a prior price, then publishes only the carried grades', async () => {
    render(<LeafPriceBoard revision={0} />)
    fireEvent.click(await screen.findByRole('button', { name: CARRY_LABEL }))

    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByText(/Chưa có giá kỳ trước cho: Búp 2/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận giữ giá' }))
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/leaf-prices/today',
        expect.objectContaining({ method: 'PUT', body: JSON.stringify({ prices: [{ grade_id: 'g1', price_vnd_per_kg: 45000 }] }) })
      )
    )
  })

  it('is disabled when no grade has a prior price to keep', async () => {
    ;(fetchJson as jest.Mock).mockResolvedValue({
      data: { ...idleMonday, prices: idleMonday.prices.map((p) => ({ ...p, yesterday_vnd_per_kg: null, prior_date: null })) },
    })
    render(<LeafPriceBoard revision={0} />)
    expect(await screen.findByRole('button', { name: CARRY_LABEL })).toBeDisabled()
  })
})

describe('WeighingForm price banner', () => {
  const BANNER = 'Chưa công bố bảng giá hôm nay — nhờ Giám đốc bấm duyệt giá ngày'

  it('shows the banner when no grade has a price published today', async () => {
    ;(fetchJson as jest.Mock).mockResolvedValue({ data: idleMonday })
    render(<WeighingForm onSaved={() => undefined} />)
    expect(await screen.findByText(BANNER)).toBeInTheDocument()
  })

  it('hides the banner once a price is published today', async () => {
    ;(fetchJson as jest.Mock).mockResolvedValue({
      data: { ...idleMonday, published_at: '2026-11-30T01:00:00.000Z', prices: [{ ...idleMonday.prices[0], price_vnd_per_kg: 46000 }, idleMonday.prices[1]] },
    })
    render(<WeighingForm onSaved={() => undefined} />)
    await waitFor(() => expect(fetchJson).toHaveBeenCalled())
    expect(screen.queryByText(BANNER)).not.toBeInTheDocument()
  })
})
