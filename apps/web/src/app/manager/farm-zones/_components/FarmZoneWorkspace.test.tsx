// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { fireEvent, render, screen, within } from '@testing-library/react'
import FarmZoneWorkspace from './FarmZoneWorkspace'

jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams('householdId=ho%261') }))
jest.mock('./FarmZoneMap', () => ({
  __esModule: true, default: () => null, hasValidGeometry: () => false,
}))

const parcels = [
  { id: '1', parcel_code: 'TC-01', status: 'TENDING', area_ha: 1.25, crop_type: 'Chè' },
  { id: '2', parcel_code: 'TC-02', status: 'ACTIVE', area_ha: 0, crop_type: 'Chè' },
  { id: '3', parcel_code: 'TC-03', status: 'DRAFT', area_ha: null, crop_type: 'Sen' },
]

it('keeps unknown areas distinct from zero and limits the summary and selection to visible parcels', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ data: parcels }) })
  render(<FarmZoneWorkspace />)
  await screen.findByRole('checkbox', { name: 'Chọn TC-01' })
  expect(global.fetch).toHaveBeenCalledWith('/api/farm/parcels?household_id=ho%261')
  const summary = within(screen.getByRole('region', { name: 'Dữ liệu tổng hợp' }))
  const total = () => summary.getByText('Tổng diện tích').nextElementSibling
  expect(total()).toHaveTextContent('—')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn TC-01' }))
  expect(screen.getByRole('button', { name: 'Xuất đã chọn (1)' })).toBeEnabled()
  fireEvent.change(screen.getByLabelText('Loại cây trồng'), { target: { value: 'Chè' } })
  expect(total()).toHaveTextContent('1,25 ha')
  expect(screen.getByRole('button', { name: 'Xuất danh sách' })).toBeEnabled()
  fireEvent.change(screen.getByLabelText('Đến (ha)'), { target: { value: '0' } })
  expect(total()).toHaveTextContent('0,00 ha')
  expect(screen.getByRole('checkbox', { name: 'Chọn TC-02' })).toBeEnabled()
  expect(screen.queryByRole('checkbox', { name: 'Chọn TC-01' })).toBeNull()
})
