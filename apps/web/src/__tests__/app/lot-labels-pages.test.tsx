// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import ManagerLabelsPage from '@/app/manager/lots/[lot_code]/labels/page'
import OfficerLabelsPage from '@/app/officer/lots/[lot_code]/labels/page'

const role = { current: 'manager' }
jest.mock('@/auth', () => ({ auth: jest.fn(async () => ({ user: { role: role.current } })) }))
const loadTrace = jest.fn()
jest.mock('@/lib/lots/lot-trace-page', () => ({ loadLotTraceOrNull: (...a: unknown[]) => loadTrace(...a) }))
jest.mock('@/components/features/lots/LotLabelSheet', () => ({ LotLabelSheet: () => <div data-testid="label-sheet" /> }))
jest.mock('next/navigation', () => ({ notFound: jest.fn(), redirect: jest.fn() }))

const trace = (status: string) => ({ lot_code: 'TC-1', status, total_weight_kg: 5, dry_grade: null, htx_name: 'HTX' })

describe.each([['manager', ManagerLabelsPage], ['officer', OfficerLabelsPage]])('%s labels page', (r, Page) => {
  beforeEach(() => { role.current = r })

  test('a READY lot shows the notice and no label sheet', async () => {
    loadTrace.mockResolvedValue(trace('READY'))
    render(await (Page as any)({ params: { lot_code: 'TC-1' } }))
    expect(screen.getByText(/Xuất QR trước khi in tem/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Quay lại lô' })).toHaveAttribute('href', r === 'officer' ? '/officer/lots' : '/manager/lots/TC-1')
    expect(screen.queryByTestId('label-sheet')).not.toBeInTheDocument()
  })

  test('a QR_EXPORTED lot renders the label sheet', async () => {
    loadTrace.mockResolvedValue(trace('QR_EXPORTED'))
    render(await (Page as any)({ params: { lot_code: 'TC-1' } }))
    expect(screen.getByTestId('label-sheet')).toBeInTheDocument()
    expect(screen.queryByText(/Xuất QR trước khi in tem/)).not.toBeInTheDocument()
  })
})
