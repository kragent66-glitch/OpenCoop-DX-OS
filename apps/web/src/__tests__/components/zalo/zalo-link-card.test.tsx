// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { ZaloLinkCard } from '@/components/features/zalo/ZaloLinkCard'

const ok = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => ({ data }) })
let linked = false
let available = true

beforeEach(() => {
  linked = false
  available = true
  Object.assign(navigator, { clipboard: { writeText: jest.fn(async () => undefined) } })
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/zalo/link/status') return ok({ linked, linked_at: linked ? '2026-12-01T03:00:00.000Z' : null, available })
    if (url === '/api/zalo/link' && init?.method === 'POST') return ok({ code: 'AbCdEfGhIjKlMnOp', expires_at: '2026-12-01T03:10:00.000Z' }, 201)
    if (url === '/api/zalo/link' && init?.method === 'DELETE') { linked = false; return ok({ unlinked: true }) }
    return ok({}, 404)
  }) as unknown as typeof fetch
})

describe('ZaloLinkCard', () => {
  it('shows the code once it is asked for, copies it and says it is single use', async () => {
    render(<ZaloLinkCard />)
    fireEvent.click(await screen.findByRole('button', { name: 'Lấy mã kết nối' }))
    expect(await screen.findByText('AbCdEfGhIjKlMnOp')).toBeInTheDocument()
    expect(screen.getByText(/dùng một lần, hết hạn sau 10 phút/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Sao chép' }))
    expect(await screen.findByRole('button', { name: 'Đã sao chép' })).toBeInTheDocument()
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('AbCdEfGhIjKlMnOp')
  })

  it('offers to unlink when linked, and shows the load error when the status cannot be read', async () => {
    linked = true
    const { unmount } = render(<ZaloLinkCard />)
    fireEvent.click(await screen.findByRole('button', { name: 'Gỡ liên kết' }))
    expect(await screen.findByRole('button', { name: 'Lấy mã kết nối' })).toBeInTheDocument()
    unmount()
    ;(global.fetch as jest.Mock).mockImplementation(async () => ok({}, 500))
    render(<ZaloLinkCard />)
    expect(await screen.findByLabelText('Kết nối Zalo')).toBeInTheDocument()
  })

  it('renders nothing while inbound is unavailable, and never says the OA belongs to the cooperative', async () => {
    available = false
    const { container } = render(<ZaloLinkCard />)
    await waitFor(() => expect(global.fetch).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(container).toBeEmptyDOMElement()
  })

  it('names the platform OA in its copy', async () => {
    render(<ZaloLinkCard />)
    expect(await screen.findByText(/Zalo OA của nền tảng/)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('OA của HTX')
  })
})
