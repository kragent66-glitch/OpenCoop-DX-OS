// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { RecallDrillPanel } from '@/components/features/lineage/RecallDrillPanel'
import type { RecallDrillReport } from '@/domain/lineage/lineage-graph'

const report: RecallDrillReport = {
  dry_run: true, root: { kind: 'parcel', code: 'TC-A1' }, elapsed_ms: 3,
  nodes: [{ id: 'parcel:p1', kind: 'parcel', code: 'TC-A1' }, { id: 'batch:b1', kind: 'batch', code: 'TC-MS-1' }, { id: 'lot:l1', kind: 'lot', code: 'TC-L1' }, { id: 'order:O1', kind: 'order', code: 'O1' }],
  edges: [{ from: 'parcel:p1', to: 'batch:b1' }, { from: 'batch:b1', to: 'lot:l1' }, { from: 'lot:l1', to: 'order:O1' }],
  blast_radius: { parcel_codes: ['TC-A1'], ticket_count: 4, batch_codes: ['TC-MS-1'], lot_codes: ['TC-L1'], affected_orders: [{ order_no: 'O1', kind: 'RETAIL', recipient_label: 'Khách lẻ (tea-shop)', lot_code: 'TC-L1', delivered_g: 500 }], remaining_stock_g: 9500 },
}

const run = (code: string) => {
  fireEvent.change(screen.getByLabelText('Mã cần truy vết'), { target: { value: code } })
  fireEvent.click(screen.getByRole('button', { name: 'Chạy thử thu hồi' }))
}

describe('RecallDrillPanel', () => {
  afterEach(() => jest.restoreAllMocks())

  it('shows the blast radius in plain Vietnamese and the tree', async () => {
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ data: report }) })) as unknown as typeof fetch
    render(<RecallDrillPanel />)
    run('TC-A1')
    expect(await screen.findByText(/Nếu thu hồi/)).toHaveTextContent('ảnh hưởng 1 thửa, 4 phiếu cân, 1 mẻ, 1 lô; đã giao theo 1 đơn hàng')
    expect(screen.getByText('TC-MS-1')).toBeInTheDocument()
    expect(screen.getByText(/Khách lẻ \(tea-shop\), 0,5 kg/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Tải bằng chứng' })).toBeInTheDocument()
  })

  it('shows the server message when the code is unknown', async () => {
    global.fetch = jest.fn(async () => ({ ok: false, json: async () => ({ error: { message: 'Không tìm thấy mã cần truy vết.' } }) })) as unknown as typeof fetch
    render(<RecallDrillPanel />)
    run('ZZZ')
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Không tìm thấy mã cần truy vết.'))
  })
})
