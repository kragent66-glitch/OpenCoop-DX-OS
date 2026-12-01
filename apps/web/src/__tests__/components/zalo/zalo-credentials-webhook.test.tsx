// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { toast } from 'sonner'
import { ZaloCredentialsForm } from '@/app/platform/zalo/_components/ZaloCredentialsForm'

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

const wrap = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ data }) })

const CONFIGURED = {
  configured: true,
  access_token_last4: 'wxyz',
  expires_at: '2026-12-31T00:00:00+07:00',
  updated_at: '2026-11-28T03:00:00.000Z',
  app_id: 'app-123',
  webhook_secret_configured: true,
}

describe('ZaloCredentialsForm webhook fields', () => {
  it('shows the app id, but the webhook key is write-only: only a configured flag, never the key', async () => {
    global.fetch = jest.fn(async () => wrap(CONFIGURED)) as unknown as typeof fetch
    const { container } = render(<ZaloCredentialsForm />)

    expect(await screen.findByText('Đã lưu khoá webhook')).toBeInTheDocument()
    expect(screen.getByLabelText('App ID Zalo')).toHaveValue('app-123')
    const webhookKey = screen.getByLabelText('Khoá ký webhook')
    expect(webhookKey).toHaveAttribute('type', 'password')
    expect(webhookKey).toHaveValue('')
    // The access and refresh token inputs keep their places: the first two password inputs.
    expect(container.querySelectorAll('input[type="password"]')[0]).not.toBe(webhookKey)
  })

  it('sends app_id and webhook_secret with the save when they are filled', async () => {
    const puts: unknown[] = []
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        puts.push(JSON.parse(String(init.body)))
        return wrap(CONFIGURED)
      }
      return wrap({ configured: false, access_token_last4: null, expires_at: null, updated_at: null, app_id: null, webhook_secret_configured: false })
    }) as unknown as typeof fetch
    const { container } = render(<ZaloCredentialsForm />)
    await screen.findByText('Chưa có token')

    fireEvent.change(container.querySelectorAll('input[type="password"]')[0] as HTMLInputElement, { target: { value: 'access-token-wxyz' } })
    fireEvent.change(container.querySelectorAll('input[type="password"]')[1] as HTMLInputElement, { target: { value: 'refresh-token' } })
    fireEvent.change(container.querySelector('input[type="datetime-local"]') as HTMLInputElement, { target: { value: '2026-12-31T00:00' } })
    fireEvent.change(screen.getByLabelText('App ID Zalo'), { target: { value: 'app-123' } })
    fireEvent.change(screen.getByLabelText('Khoá ký webhook'), { target: { value: 'signing-key' } })
    fireEvent.click(screen.getByRole('button', { name: 'Lưu token' }))

    await screen.findByText('Đã lưu khoá webhook')
    expect(puts[0]).toEqual({
      access_token: 'access-token-wxyz',
      refresh_token: 'refresh-token',
      expires_at: '2026-12-31T00:00:00+07:00',
      app_id: 'app-123',
      webhook_secret: 'signing-key',
    })
    expect(document.body.textContent).not.toContain('signing-key')
  })
  it('rejects an app id outside the server alphabet before sending, and says why', async () => {
    const puts: unknown[] = []
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') puts.push(init.body)
      return wrap({ configured: false, access_token_last4: null, expires_at: null, updated_at: null, app_id: null, webhook_secret_configured: false })
    }) as unknown as typeof fetch
    const { container } = render(<ZaloCredentialsForm />)
    await screen.findByText('Chưa có token')

    fireEvent.change(container.querySelectorAll('input[type="password"]')[0] as HTMLInputElement, { target: { value: 'a' } })
    fireEvent.change(container.querySelectorAll('input[type="password"]')[1] as HTMLInputElement, { target: { value: 'b' } })
    fireEvent.change(container.querySelector('input[type="datetime-local"]') as HTMLInputElement, { target: { value: '2026-12-31T00:00' } })
    fireEvent.change(screen.getByLabelText('App ID Zalo'), { target: { value: 'bad id!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Lưu token' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(puts).toHaveLength(0)
    expect(screen.getByLabelText('Khoá ký webhook')).toHaveAttribute('autocomplete', 'new-password')
  })
})
