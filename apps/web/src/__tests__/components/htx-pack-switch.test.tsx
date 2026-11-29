// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { toast } from 'sonner'
import { HtxPackSwitch } from '@/app/platform/_components/HtxPackSwitch'

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

const fetchMock = jest.fn()
beforeEach(() => {
  jest.clearAllMocks()
  global.fetch = fetchMock as unknown as typeof fetch
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) })
})

const box = () => screen.getByRole('checkbox', { name: 'Gói chè (tea-core)' })

describe('HtxPackSwitch', () => {
  test('shows the tea pack unchecked for a cooperative without packs', () => {
    render(<HtxPackSwitch htxCode="ST" initialPacks={[]} />)
    expect(box()).not.toBeChecked()
  })

  test('shows the tea pack checked for a tea cooperative', () => {
    render(<HtxPackSwitch htxCode="TC" initialPacks={['tea-core']} />)
    expect(box()).toBeChecked()
  })

  test('checking the box saves the new list through the route', async () => {
    render(<HtxPackSwitch htxCode="ST" initialPacks={[]} />)
    fireEvent.click(box())
    await waitFor(() => expect(box()).toBeChecked())
    expect(fetchMock).toHaveBeenCalledWith('/api/platform/htx/ST/packs', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ packs: ['tea-core'] }) }))
  })

  test('unchecking the box saves an empty list', async () => {
    render(<HtxPackSwitch htxCode="TC" initialPacks={['tea-core']} />)
    fireEvent.click(box())
    await waitFor(() => expect(box()).not.toBeChecked())
    expect(fetchMock).toHaveBeenCalledWith('/api/platform/htx/TC/packs', expect.objectContaining({ body: JSON.stringify({ packs: [] }) }))
  })

  test('the checkbox keeps keyboard focus after a toggle and its save', async () => {
    render(<HtxPackSwitch htxCode="ST" initialPacks={[]} />)
    box().focus()
    fireEvent.click(box())
    await waitFor(() => expect(box()).toBeChecked())
    expect(box()).toHaveFocus()
  })

  test('a click while a save is running is ignored', async () => {
    fetchMock.mockReturnValue(new Promise(() => undefined))
    render(<HtxPackSwitch htxCode="ST" initialPacks={[]} />)
    fireEvent.click(box())
    fireEvent.click(box())
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test('a failed save shows an error and keeps the old state', async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({}) })
    render(<HtxPackSwitch htxCode="TC" initialPacks={['tea-core']} />)
    fireEvent.click(box())
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Không lưu được gói ngành. Thử lại sau.'))
    expect(box()).toBeChecked()
  })
})
