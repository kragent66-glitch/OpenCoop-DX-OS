// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { CareEntryButton } from '@/components/features/care/CareEntryButton'
import { PublicTrace } from '@/components/features/qr/PublicTrace'
import { StorefrontView } from '@/app/htx/[htx_code]/_components/StorefrontView'
import type { LotTraceData } from '@/domain/entities/lot-trace-data'

const LINK = 'https://t.me/OpenCoopBot?start=shop_TC'
const trace = {
  lot_code: 'TC-CHE-1', commodity: 'Chè', quality_grade: null, status: 'READY', packaging_date: null, packaging_spec: null, total_weight_kg: null,
  qr_image_url: null, created_at: new Date(), is_harvest_safe: true, latest_safe_harvest_date: null, parcels: [], journal_summaries: [], certificate_keys: [], htx_name: 'HTX Thử',
} as LotTraceData
const htx = { id: 'h', htx_code: 'TC', name: 'HTX Thử', address: 'Thái Nguyên', created_at: new Date('2020-01-01'), total_area_ha: 10, contact_phone: null, contact_email: null, lots: [], _count: { households: 3 } }

describe('"Hỏi HTX qua Telegram" button', () => {
  it('is a link to the bot deep link that opens safely in a new tab', () => {
    render(<CareEntryButton href={LINK} />)
    const a = screen.getByRole('link', { name: /Hỏi HTX qua Telegram/ })
    expect(a).toHaveAttribute('href', LINK)
    expect(a).toHaveAttribute('rel', expect.stringContaining('noopener'))
  })

  it('shows on the trace page and on the storefront only when a link is given (care enabled)', () => {
    const certificateState = () => 'VALID' as const
    const { rerender } = render(<PublicTrace trace={trace} verification={[]} certificateState={certificateState} careLink={LINK} />)
    expect(screen.getByRole('link', { name: /Hỏi HTX qua Telegram/ })).toHaveAttribute('href', LINK)
    rerender(<PublicTrace trace={trace} verification={[]} certificateState={certificateState} careLink={null} />)
    expect(screen.queryByRole('link', { name: /Hỏi HTX qua Telegram/ })).not.toBeInTheDocument()
    rerender(<PublicTrace trace={trace} verification={[]} certificateState={certificateState} />)
    expect(screen.queryByRole('link', { name: /Hỏi HTX qua Telegram/ })).not.toBeInTheDocument()

    const { unmount } = render(<StorefrontView htx={htx as never} careLink={LINK} />)
    expect(screen.getAllByRole('link', { name: /Hỏi HTX qua Telegram/ }).length).toBeGreaterThan(0)
    unmount()
    render(<StorefrontView htx={htx as never} careLink={null} />)
    expect(screen.queryAllByRole('link', { name: /Hỏi HTX qua Telegram/ })).toHaveLength(0)
  })
})
