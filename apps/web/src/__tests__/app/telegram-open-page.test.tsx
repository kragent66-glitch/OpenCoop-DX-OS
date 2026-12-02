/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import TelegramOpenPage from '@/app/telegram/open/page'
import { auth } from '@/auth'

jest.mock('@/auth', () => ({ auth: jest.fn() }))
jest.mock('next/navigation', () => ({ redirect: jest.fn() }))
jest.mock('@/components/features/telegram/TelegramOpenBinder', () => ({ TelegramOpenBinder: () => null }))

describe('/telegram/open for an accountant', () => {
  it('resolves the Mở trên web target instead of throwing', async () => {
    ;(auth as jest.Mock).mockResolvedValue({ user: { id: 'a1', role: 'accountant' } })
    const page = (await TelegramOpenPage({ searchParams: { to: '/accountant/ai?proposal=abc' } })) as { props: { children: { props: { target: string } } } }
    expect(page.props.children.props.target).toBe('/accountant/ai?proposal=abc')
  })
})
