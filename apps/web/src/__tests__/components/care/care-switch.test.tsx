// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { toast } from 'sonner'
import { CareSwitch } from '@/components/features/care/CareSwitch'

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

const fetchJsonMock = jest.fn()
jest.mock('@/lib/api/fetch-json', () => ({
  fetchJson: (...args: unknown[]) => fetchJsonMock(...args),
  LOAD_FAILED_MESSAGE: 'Không thể tải dữ liệu. Vui lòng thử lại sau.',
}))

beforeEach(() => {
  jest.clearAllMocks()
  global.fetch = jest.fn() as unknown as typeof fetch
})

describe('CareSwitch', () => {
  test('a manager can turn customer care on, and the change is saved to the care setting', async () => {
    fetchJsonMock.mockResolvedValue({ data: { enabled: false, can_edit: true } })
    ;(global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ data: { enabled: true, can_edit: true } }) })
    render(<CareSwitch />)

    const toggle = (await screen.findByRole('switch', { name: 'Tư vấn khách hàng bằng AI' })) as HTMLInputElement
    expect(toggle).not.toBeChecked()
    expect(toggle).toBeEnabled()
    expect(screen.getByText('Đang tắt')).toBeInTheDocument()

    fireEvent.click(toggle)

    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/agent/settings/care',
        expect.objectContaining({ method: 'PUT', body: JSON.stringify({ enabled: true }) })
      )
    )
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Tư vấn khách hàng bằng AI' })).toBeChecked())
    expect(toast.success).toHaveBeenCalled()
  })

  test('an officer sees the state read-only, with the reason, and cannot change it', async () => {
    fetchJsonMock.mockResolvedValue({ data: { enabled: true, can_edit: false } })
    render(<CareSwitch />)

    const toggle = await screen.findByRole('switch', { name: 'Tư vấn khách hàng bằng AI' })
    expect(toggle).toBeChecked()
    expect(toggle).toBeDisabled()
    expect(screen.getByText('Đang bật')).toBeInTheDocument()
    expect(screen.getByText('Chỉ trưởng HTX bật hoặc tắt.')).toBeInTheDocument()
  })

  test('a failed save keeps the previous state and shows the server message', async () => {
    fetchJsonMock.mockResolvedValue({ data: { enabled: false, can_edit: true } })
    ;(global.fetch as jest.Mock).mockResolvedValue({
      ok: false,
      json: async () => ({ error: { code: 'forbidden', message: 'Chỉ trưởng HTX được bật hoặc tắt tư vấn khách hàng.' } }),
    })
    render(<CareSwitch />)

    fireEvent.click(await screen.findByRole('switch', { name: 'Tư vấn khách hàng bằng AI' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Chỉ trưởng HTX được bật hoặc tắt tư vấn khách hàng.')
    expect(screen.getByRole('switch', { name: 'Tư vấn khách hàng bằng AI' })).not.toBeChecked()
  })

  test('a failed read shows an alert instead of a switch', async () => {
    fetchJsonMock.mockRejectedValue(new Error('boom'))
    render(<CareSwitch />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Không thể tải dữ liệu')
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  })
})
