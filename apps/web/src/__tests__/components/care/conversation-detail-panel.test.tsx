// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { toast } from 'sonner'
import { ConversationDetailPanel } from '@/components/features/care/ConversationDetailPanel'

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

const fetchJsonMock = jest.fn()
jest.mock('@/lib/api/fetch-json', () => ({
  fetchJson: (...args: unknown[]) => fetchJsonMock(...args),
  LOAD_FAILED_MESSAGE: 'Không thể tải dữ liệu. Vui lòng thử lại sau.',
}))

const ID = 'a1b2c3d4-0000-4000-8000-000000000001'
const NOW = new Date().toISOString()

function detailBody(sessionOverrides: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return {
    data: {
      session: {
        id: ID,
        channel: 'telegram',
        kind: 'sales',
        status: 'open',
        customer_label: 'Khách #a1b2',
        assigned_to: null,
        assigned_to_me: false,
        handed_off_at: null,
        last_message_at: NOW,
        created_at: NOW,
        ...sessionOverrides,
      },
      messages: [
        { id: 1, role: 'user', content: 'Trà ô long còn không?', intent: null, created_at: NOW },
        { id: 2, role: 'assistant', content: 'Dạ còn ạ, shop có sẵn ạ.', intent: null, created_at: NOW },
        { id: 3, role: 'staff', content: 'Cô cần bao nhiêu gói ạ?', intent: null, created_at: NOW },
      ],
      summary_parts: null,
      quick_replies: ['Dạ shop còn hàng ạ.', 'Cô cần loại nào ạ?'],
      ...extra,
    },
  }
}

function actionButton(name: string) {
  return screen.queryByRole('button', { name })
}

async function renderWith(
  sessionOverrides: Record<string, unknown>,
  extra: Record<string, unknown> = {},
  role: 'manager' | 'officer' = 'manager'
) {
  fetchJsonMock.mockResolvedValue(detailBody(sessionOverrides, extra))
  render(<ConversationDetailPanel id={ID} basePath={`/${role}`} role={role} />)
  await screen.findByText('Trà ô long còn không?')
}

beforeEach(() => {
  jest.clearAllMocks()
  global.fetch = jest.fn() as unknown as typeof fetch
})

describe('ConversationDetailPanel: thread and summary', () => {
  test('shows an alert when the conversation cannot be loaded', async () => {
    fetchJsonMock.mockRejectedValue(new Error('boom'))
    render(<ConversationDetailPanel id={ID} basePath="/manager" role="manager" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Không thể tải dữ liệu')
  })

  test('marks customer, AI and staff messages with distinct labels', async () => {
    await renderWith({})
    const thread = screen.getByRole('log', { name: 'Tin nhắn' })
    expect(within(thread).getByText('Khách')).toBeInTheDocument()
    expect(within(thread).getByText('AI')).toBeInTheDocument()
    expect(within(thread).getByText('Cán bộ')).toBeInTheDocument()
    expect(within(thread).getByText('Dạ còn ạ, shop có sẵn ạ.')).toBeInTheDocument()
  })

  test('shows the four-part summary, or the empty state before the first summary', async () => {
    await renderWith({}, {
      summary_parts: { chu_de: 'Hỏi giá trà', yeu_cau: 'Mua 2 gói', trang_thai: 'Chờ trả lời', viec_can_lam: 'Báo giá' },
    })
    expect(screen.getByText('Chủ đề chính')).toBeInTheDocument()
    expect(screen.getByText('Hỏi giá trà')).toBeInTheDocument()
    expect(screen.getByText('Việc cần làm')).toBeInTheDocument()
    expect(screen.getByText('Báo giá')).toBeInTheDocument()
  })

  test('the summary card has an empty state when there is no summary yet', async () => {
    await renderWith({})
    expect(screen.getByText('Chưa có tóm tắt — sẽ có sau vài tin nhắn')).toBeInTheDocument()
  })
})

describe('ConversationDetailPanel: actions per status', () => {
  test('an open conversation offers takeover and close, and says a person must take it to reply', async () => {
    await renderWith({ status: 'open' })
    expect(actionButton('Tiếp nhận tư vấn')).toBeInTheDocument()
    expect(actionButton('Đóng phiên')).toBeInTheDocument()
    expect(actionButton('Trả lại cho AI')).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Trả lời khách' })).not.toBeInTheDocument()
    expect(screen.getByText('Bấm Tiếp nhận tư vấn để trả lời.')).toBeInTheDocument()
  })

  test('a handed-off conversation held by me offers give-back and close, with the reply box', async () => {
    await renderWith({ status: 'handed_off', assigned_to: 'me', assigned_to_me: true })
    expect(actionButton('Tiếp nhận tư vấn')).not.toBeInTheDocument()
    expect(actionButton('Trả lại cho AI')).toBeInTheDocument()
    expect(actionButton('Đóng phiên')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Trả lời khách' })).toBeInTheDocument()
  })

  test('an officer on a session held by someone else sees only the note, with no action and no reply box', async () => {
    await renderWith({ status: 'handed_off', assigned_to: 'other', assigned_to_me: false }, {}, 'officer')
    expect(actionButton('Tiếp nhận tư vấn')).not.toBeInTheDocument()
    expect(actionButton('Nhận lại phiên')).not.toBeInTheDocument()
    expect(actionButton('Trả lại cho AI')).not.toBeInTheDocument()
    expect(actionButton('Đóng phiên')).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Trả lời khách' })).not.toBeInTheDocument()
    expect(screen.getByText('Người khác đang tiếp nhận phiên này.')).toBeInTheDocument()
  })

  test('a handed-off conversation nobody holds (after an automatic handoff) can be taken over', async () => {
    await renderWith({ status: 'handed_off', assigned_to: null })
    expect(actionButton('Tiếp nhận tư vấn')).toBeInTheDocument()
    expect(actionButton('Trả lại cho AI')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Trả lời khách' })).not.toBeInTheDocument()
  })

  test('a closed conversation offers no actions and no reply box', async () => {
    await renderWith({ status: 'closed' })
    expect(actionButton('Tiếp nhận tư vấn')).not.toBeInTheDocument()
    expect(actionButton('Trả lại cho AI')).not.toBeInTheDocument()
    expect(actionButton('Đóng phiên')).not.toBeInTheDocument()
    expect(screen.getByText('Phiên đã đóng. Không gửi thêm tin nhắn được.')).toBeInTheDocument()
  })

  test('a Zalo conversation says its replies wait for the Zalo API check', async () => {
    await renderWith({ channel: 'zalo', status: 'handed_off', assigned_to: 'me', assigned_to_me: true })
    expect(screen.getByText('Kênh Zalo đang chờ kiểm API — tin sẽ gửi khi bật')).toBeInTheDocument()
  })
})

describe('ConversationDetailPanel: replies and quick replies', () => {
  test('a quick reply fills the box and is not sent', async () => {
    await renderWith({ status: 'handed_off', assigned_to: 'me', assigned_to_me: true })
    fireEvent.click(screen.getByRole('button', { name: 'Dạ shop còn hàng ạ.' }))
    expect(screen.getByRole('textbox', { name: 'Trả lời khách' })).toHaveValue('Dạ shop còn hàng ạ.')
    expect(global.fetch).not.toHaveBeenCalled()
  })

  test('the box counts characters against 1000 and sending posts the trimmed text to the session', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, status: 201, json: async () => ({ data: { sent: true } }) })
    await renderWith({ status: 'handed_off', assigned_to: 'me', assigned_to_me: true })
    const box = screen.getByRole('textbox', { name: 'Trả lời khách' })
    expect(screen.getByText('0/1000')).toBeInTheDocument()

    fireEvent.change(box, { target: { value: '  Dạ em gửi báo giá ạ.  ' } })
    expect(screen.getByText('24/1000')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Gửi tin nhắn' }))

    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith(
        `/api/agent/conversations/${ID}/messages`,
        expect.objectContaining({ method: 'POST', body: JSON.stringify({ text: 'Dạ em gửi báo giá ạ.' }) })
      )
    )
    await waitFor(() => expect(box).toHaveValue(''))
  })

  test('the send button is disabled while the box is empty', async () => {
    await renderWith({ status: 'handed_off', assigned_to: 'me', assigned_to_me: true })
    expect(screen.getByRole('button', { name: 'Gửi tin nhắn' })).toBeDisabled()
  })
})

describe('ConversationDetailPanel: who may act on a session held by someone else', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  test('a manager sees "Nhận lại phiên" with give-back and close, and no plain takeover', async () => {
    await renderWith({ status: 'handed_off', assigned_to: 'other', assigned_to_me: false }, {}, 'manager')
    expect(actionButton('Nhận lại phiên')).toBeInTheDocument()
    expect(actionButton('Tiếp nhận tư vấn')).not.toBeInTheDocument()
    expect(actionButton('Trả lại cho AI')).toBeInTheDocument()
    expect(actionButton('Đóng phiên')).toBeInTheDocument()
    expect(screen.getByText('Bấm Nhận lại phiên để trả lời.')).toBeInTheDocument()
  })

  test('a manager who declines the confirmation takes nothing', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(false)
    await renderWith({ status: 'handed_off', assigned_to: 'other', assigned_to_me: false }, {}, 'manager')
    fireEvent.click(screen.getByRole('button', { name: 'Nhận lại phiên' }))
    expect(confirmSpy).toHaveBeenCalledWith('Phiên đang do người khác tiếp nhận. Bạn nhận lại?')
    expect(global.fetch).not.toHaveBeenCalled()
  })

  test('a manager who confirms takes the session back through the takeover endpoint', async () => {
    jest.spyOn(window, 'confirm').mockReturnValue(true)
    ;(global.fetch as jest.Mock).mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: {} }) })
    await renderWith({ status: 'handed_off', assigned_to: 'other', assigned_to_me: false }, {}, 'manager')
    fireEvent.click(screen.getByRole('button', { name: 'Nhận lại phiên' }))
    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith(`/api/agent/conversations/${ID}/takeover`, { method: 'POST' })
    )
  })

  test('an officer on an open conversation nobody holds can take it over or close it, not give it back', async () => {
    await renderWith({ status: 'open' }, {}, 'officer')
    expect(actionButton('Tiếp nhận tư vấn')).toBeInTheDocument()
    expect(actionButton('Đóng phiên')).toBeInTheDocument()
    expect(actionButton('Nhận lại phiên')).not.toBeInTheDocument()
    expect(actionButton('Trả lại cho AI')).not.toBeInTheDocument()
  })

  test('an officer holding a session gives it back or closes it', async () => {
    await renderWith({ status: 'handed_off', assigned_to: 'me', assigned_to_me: true }, {}, 'officer')
    expect(actionButton('Trả lại cho AI')).toBeInTheDocument()
    expect(actionButton('Đóng phiên')).toBeInTheDocument()
    expect(actionButton('Nhận lại phiên')).not.toBeInTheDocument()
  })

  test('an officer on a handed-off session nobody holds can take it over, give it back or close it', async () => {
    await renderWith({ status: 'handed_off', assigned_to: null }, {}, 'officer')
    expect(actionButton('Tiếp nhận tư vấn')).toBeInTheDocument()
    expect(actionButton('Trả lại cho AI')).toBeInTheDocument()
    expect(actionButton('Đóng phiên')).toBeInTheDocument()
  })
})

describe('ConversationDetailPanel: conflicts', () => {
  test('a close answered with care_session_not_yours reloads and says the session is held by someone else', async () => {
    await renderWith({ status: 'handed_off', assigned_to: 'other', assigned_to_me: false }, {}, 'manager')
    ;(global.fetch as jest.Mock).mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ error: { code: 'care_session_not_yours', message: 'x' } }),
    })
    fetchJsonMock.mockClear()

    fireEvent.click(screen.getByRole('button', { name: 'Đóng phiên' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Phiên đang do người khác tiếp nhận'))
    expect(fetchJsonMock).toHaveBeenCalledWith(`/api/agent/conversations/${ID}`)
  })

  test('a takeover answered with 409 reloads the conversation and says someone else took it', async () => {
    await renderWith({ status: 'open' })
    ;(global.fetch as jest.Mock).mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ error: { code: 'care_session_transition', message: 'Phiên đã đổi trạng thái.' } }),
    })
    fetchJsonMock.mockClear()

    fireEvent.click(screen.getByRole('button', { name: 'Tiếp nhận tư vấn' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Phiên vừa được người khác tiếp nhận'))
    expect(fetchJsonMock).toHaveBeenCalledWith(`/api/agent/conversations/${ID}`)
  })

  test('a reply answered with 409 reloads the conversation and says someone else took it', async () => {
    await renderWith({ status: 'handed_off', assigned_to: 'me', assigned_to_me: true })
    ;(global.fetch as jest.Mock).mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ error: { code: 'care_session_transition', message: 'x' } }),
    })
    fireEvent.change(screen.getByRole('textbox', { name: 'Trả lời khách' }), { target: { value: 'Dạ ạ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Gửi tin nhắn' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Phiên vừa được người khác tiếp nhận'))
  })

  test('another failure shows the server message next to the actions', async () => {
    await renderWith({ status: 'open' })
    ;(global.fetch as jest.Mock).mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: { code: 'internal', message: 'Hệ thống đang bận.' } }),
    })
    fireEvent.click(screen.getByRole('button', { name: 'Đóng phiên' }))
    expect(await screen.findByText('Hệ thống đang bận.')).toBeInTheDocument()
  })
})
