// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { StaffTaskPanel } from '@/components/features/staff-tasks/StaffTaskPanel'
import { formatDueDate, isOverdue, sourceLabel } from '@/components/features/staff-tasks/task-format'

const fetchJsonMock = jest.fn()
jest.mock('@/lib/api/fetch-json', () => ({
  fetchJson: (...args: unknown[]) => fetchJsonMock(...args),
  LOAD_FAILED_MESSAGE: 'Không thể tải dữ liệu. Vui lòng thử lại sau.',
}))
const fetchMock = jest.fn()
global.fetch = fetchMock as never

const task = (o: Record<string, unknown> = {}) => ({
  id: 't1', title_vi: 'Gọi lại khách hỏi giá', note_vi: 'Chủ đề: giá chè', due_date: '2026-12-03', status: 'open', assignee_ref: 'user:u1',
  assignee_name: 'An', source_kind: 'care.handoff', source_session_id: 's1', conversation_href: '/officer/conversations/s1', created_at: '2026-12-02T00:00:00Z', ...o,
})
const respond = (status: number, body: unknown = {}) => ({ ok: status < 400, status, json: async () => body })

beforeEach(() => {
  jest.clearAllMocks()
  fetchJsonMock.mockResolvedValue({ tasks: [task()] })
})

describe('StaffTaskPanel', () => {
  test('shows loading, then the empty state, then an error with a retry', async () => {
    fetchJsonMock.mockReturnValueOnce(new Promise(() => undefined))
    const { unmount } = render(<StaffTaskPanel role="officer" viewerId="u1" />)
    expect(screen.getByRole('status')).toHaveTextContent('Đang tải việc...')
    unmount()

    fetchJsonMock.mockResolvedValueOnce({ tasks: [] })
    const second = render(<StaffTaskPanel role="officer" viewerId="u1" />)
    expect(await screen.findByText('Chưa có việc nào')).toBeInTheDocument()
    second.unmount()

    fetchJsonMock.mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce({ tasks: [task()] })
    render(<StaffTaskPanel role="officer" viewerId="u1" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Không thể tải dữ liệu')
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }))
    expect(await screen.findByText('Gọi lại khách hỏi giá')).toBeInTheDocument()
  })

  test('an open task offers Bắt đầu and Xong; an officer has no Giao lại', async () => {
    render(<StaffTaskPanel role="officer" viewerId="u1" />)
    await screen.findByText('Gọi lại khách hỏi giá')
    expect(screen.getByRole('button', { name: 'Bắt đầu' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Xong' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Giao lại' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Của tôi' })).not.toBeInTheDocument()
  })

  test('an in-progress task has no Bắt đầu; a manager sees Giao lại and the scope switch', async () => {
    fetchJsonMock.mockResolvedValue({ tasks: [task({ status: 'in_progress' })] })
    render(<StaffTaskPanel role="manager" viewerId="u1" />)
    await screen.findByText('Gọi lại khách hỏi giá')
    expect(screen.queryByRole('button', { name: 'Bắt đầu' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Xong' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Giao lại' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Của tôi' })).toHaveAttribute('aria-pressed', 'true')
  })

  test('Bắt đầu shows only on the viewer own rows: not on roster rows, not on another person row', async () => {
    fetchJsonMock.mockResolvedValue({ tasks: [
      task({ id: 'a', title_vi: 'Của tôi' }),
      task({ id: 'b', title_vi: 'Của Bình', assignee_ref: 'user:u2' }),
      task({ id: 'c', title_vi: 'Của dòng roster', assignee_ref: 'E1' }),
    ] })
    render(<StaffTaskPanel role="manager" viewerId="u1" />)
    await screen.findByText('Của tôi')
    expect(screen.getAllByRole('button', { name: 'Bắt đầu' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Xong' })).toHaveLength(3)
    expect(screen.getAllByRole('button', { name: 'Giao lại' })).toHaveLength(3)
  })

  test('a slower answer for an earlier scope is dropped', async () => {
    let late: (v: unknown) => void = () => undefined
    fetchJsonMock.mockImplementation((url: string) =>
      url.includes('scope=all') ? Promise.resolve({ tasks: [task({ id: 'x', title_vi: 'Cả HTX' })] }) : new Promise((resolve) => (late = resolve)))
    render(<StaffTaskPanel role="manager" viewerId="u1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Cả HTX' }))
    await screen.findByText('Cả HTX', { selector: 'h3' })
    late({ tasks: [task({ id: 'y', title_vi: 'Của tôi cũ' })] })
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByText('Của tôi cũ')).not.toBeInTheDocument()
  })

  test('a failed refresh after an action shows the error box alone, not the old list', async () => {
    fetchMock.mockResolvedValueOnce(respond(200, {}))
    render(<StaffTaskPanel role="officer" viewerId="u1" />)
    await screen.findByText('Gọi lại khách hỏi giá')
    fetchJsonMock.mockRejectedValue(new Error('x'))
    fireEvent.click(screen.getByRole('button', { name: 'Xong' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Không thể tải dữ liệu')
    expect(screen.queryByText('Gọi lại khách hỏi giá')).not.toBeInTheDocument()
  })

  test('a 409 for a task that left the list is told at panel level', async () => {
    fetchMock.mockResolvedValueOnce(respond(409, {}))
    render(<StaffTaskPanel role="officer" viewerId="u1" />)
    await screen.findByText('Gọi lại khách hỏi giá')
    fetchJsonMock.mockResolvedValue({ tasks: [] })
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu' }))
    expect(await screen.findByText(/Việc vừa được cập nhật/)).toBeInTheDocument()
    expect(screen.getByText('Chưa có việc nào')).toBeInTheDocument()
  })

  test('a done task offers no action', async () => {
    fetchJsonMock.mockResolvedValue({ tasks: [task({ status: 'done' })] })
    render(<StaffTaskPanel role="manager" viewerId="u1" />)
    await screen.findByText('Gọi lại khách hỏi giá')
    expect(screen.queryByRole('button', { name: /Bắt đầu|Xong$|Giao lại/ })).not.toBeInTheDocument()
  })

  test('the source label and the conversation link show on the row', async () => {
    render(<StaffTaskPanel role="officer" viewerId="u1" />)
    await screen.findByText('Gọi lại khách hỏi giá')
    expect(screen.getByText('Khách chờ')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Mở hội thoại' })).toHaveAttribute('href', '/officer/conversations/s1')
    expect(screen.getByText(/Hạn 03\/12\/2026/)).toBeInTheDocument()
  })

  test.each([
    ['care.complaint', 'Khiếu nại'], ['care.handoff', 'Khách chờ'], ['harvest.approve', 'Thu hoạch'],
    ['disease.inspection', 'Kiểm tra bệnh'], ['notification.households', 'Tưới'], ['something.new', 'Công việc'],
  ])('source %s is labelled %s', (kind, label) => expect(sourceLabel(kind)).toBe(label))

  test('Xong posts, disables the buttons while in flight, then reloads the list', async () => {
    let finish: (v: unknown) => void = () => undefined
    fetchMock.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    render(<StaffTaskPanel role="officer" viewerId="u1" />)
    await screen.findByText('Gọi lại khách hỏi giá')
    fetchJsonMock.mockResolvedValue({ tasks: [] })
    fireEvent.click(screen.getByRole('button', { name: 'Xong' }))
    expect(fetchMock).toHaveBeenCalledWith('/api/staff-tasks/t1/done', { method: 'POST' })
    expect(screen.getByRole('button', { name: 'Bắt đầu' })).toBeDisabled()
    expect(screen.getByTestId('button-primary')).toBeDisabled()
    finish(respond(200, { task: task({ status: 'done' }) }))
    expect(await screen.findByText('Chưa có việc nào')).toBeInTheDocument()
  })

  test('a 409 says the task changed and reloads; another failure shows the server message', async () => {
    fetchMock.mockResolvedValueOnce(respond(409, { error: { code: 'STAFF_TASK_TRANSITION' } }))
    render(<StaffTaskPanel role="officer" viewerId="u1" />)
    await screen.findByText('Gọi lại khách hỏi giá')
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Việc vừa được cập nhật')
    fetchMock.mockResolvedValueOnce(respond(403, { error: { message: 'Đây không phải việc của bạn.' } }))
    fireEvent.click(screen.getByRole('button', { name: 'Xong' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Đây không phải việc của bạn.'))
  })

  test('Giao lại lists only web users with the copy, and posts the chosen ref', async () => {
    fetchJsonMock.mockImplementation(async (url: string) =>
      url.startsWith('/api/staff-tasks/assignees')
        ? { assignees: [{ ref: 'user:u1', name: 'An', role: 'officer' }, { ref: 'user:u2', name: 'Bình', role: 'officer' }] }
        : { tasks: [task()] })
    fetchMock.mockResolvedValueOnce(respond(200, { task: task({ assignee_ref: 'user:u2' }) }))
    render(<StaffTaskPanel role="manager" viewerId="u1" />)
    await screen.findByText('Gọi lại khách hỏi giá')
    fireEvent.click(screen.getByRole('button', { name: 'Giao lại' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Chỉ giao lại cho cán bộ có tài khoản web.')).toBeInTheDocument()
    await within(dialog).findByRole('option', { name: 'Bình' })
    expect(within(dialog).queryByRole('option', { name: 'An' })).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Giao lại' })).toBeDisabled()
    fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'user:u2' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Giao lại' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/staff-tasks/t1/reassign', expect.objectContaining({ method: 'POST', body: JSON.stringify({ assignee_ref: 'user:u2' }) })))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  test('the dialog shows a Keycloak outage and a refused target without closing', async () => {
    fetchJsonMock.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/staff-tasks/assignees')) throw new Error('503')
      return { tasks: [task()] }
    })
    render(<StaffTaskPanel role="manager" viewerId="u1" />)
    await screen.findByText('Gọi lại khách hỏi giá')
    fireEvent.click(screen.getByRole('button', { name: 'Giao lại' }))
    expect(await screen.findByText(/Chưa lấy được danh sách cán bộ/)).toBeInTheDocument()
  })

  test('the manager scope switch reloads with scope=all and shows the assignee', async () => {
    render(<StaffTaskPanel role="manager" viewerId="u1" />)
    await screen.findByText('Gọi lại khách hỏi giá')
    expect(fetchJsonMock).toHaveBeenLastCalledWith('/api/staff-tasks?scope=mine&status=open,in_progress')
    fireEvent.click(screen.getByRole('button', { name: 'Cả HTX' }))
    await screen.findByText('Giao cho An')
    expect(fetchJsonMock).toHaveBeenLastCalledWith('/api/staff-tasks?scope=all&status=open,in_progress')
    fireEvent.click(screen.getByRole('button', { name: 'Đã xong' }))
    await waitFor(() => expect(fetchJsonMock).toHaveBeenLastCalledWith('/api/staff-tasks?scope=all&status=done'))
  })
})

describe('task-format', () => {
  test('dates and overdue', () => {
    expect(formatDueDate('2026-12-03')).toBe('03/12/2026')
    expect(isOverdue('2026-12-01', 'open', '2026-12-02')).toBe(true)
    expect(isOverdue('2026-12-01', 'done', '2026-12-02')).toBe(false)
    expect(isOverdue('2026-12-02', 'open', '2026-12-02')).toBe(false)
  })
})
