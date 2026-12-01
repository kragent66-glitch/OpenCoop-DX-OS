// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { ProposalInbox } from '@/components/features/agent/ProposalInbox'
import { baseRoute, makeItem, mockApi, ok } from './proposal.fixture'

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))
jest.mock('@/lib/api/redirect-to-login', () => ({ redirectToLogin: jest.fn() }))

const ID = (n: number) => `00000000-0000-0000-0000-00000000000${n}`

describe('ProposalLanes: the approval lane', () => {
  test('groups the open proposals under their risk, highest first', async () => {
    const items = [
      makeItem({ id: ID(1), titleVi: 'Việc rủi ro thấp', risk: 'low' }),
      makeItem({ id: ID(2), titleVi: 'Việc rủi ro cao', risk: 'high', batchEligible: false }),
      makeItem({ id: ID(3), titleVi: 'Việc rủi ro vừa', risk: 'medium' }),
    ]
    mockApi((url) => baseRoute(url, items) ?? { status: 404, body: {} })

    render(<ProposalInbox role="manager" />)
    await screen.findByText('Việc rủi ro cao')

    const regions = screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))
    expect(regions).toEqual(['Rủi ro cao', 'Rủi ro trung bình', 'Rủi ro thấp'])
    const high = screen.getByRole('region', { name: 'Rủi ro cao' })
    expect(high).toContainElement(screen.getByText('Việc rủi ro cao'))
    expect(high).not.toContainElement(screen.getByText('Việc rủi ro thấp'))
  })

  test('a checkbox is disabled for an item that is not batch eligible and for a second kind', async () => {
    const items = [
      makeItem({ id: ID(1), titleVi: 'Duyệt A', kind: 'journal.reject', batchEligible: true }),
      makeItem({ id: ID(2), titleVi: 'Duyệt B', kind: 'journal.reject', batchEligible: false }),
      makeItem({ id: ID(3), titleVi: 'Duyệt C', kind: 'notification.internal', batchEligible: true }),
    ]
    mockApi((url) => baseRoute(url, items) ?? { status: 404, body: {} })

    render(<ProposalInbox role="manager" />)
    await screen.findByText('Duyệt A')

    expect(screen.getByRole('checkbox', { name: 'Chọn đề xuất: Duyệt B' })).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn đề xuất: Duyệt A' }))
    expect(screen.getByRole('checkbox', { name: 'Chọn đề xuất: Duyệt C' })).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: 'Chọn đề xuất: Duyệt A' })).toBeEnabled()
  })

  test('shows the stored verdict as a chip with its text, and the money and food safety chips', async () => {
    const items = [
      makeItem({
        id: ID(1),
        titleVi: 'Duyệt có chip',
        risk: 'medium',
        batchEligible: false,
        money: true,
        foodSafety: true,
        requestedByName: 'Nguyễn Thị Lan',
        policy: {
          verdicts: [{ rule: 'bounds', outcome: 'require_human', reason_vi: 'Vượt ngưỡng số lượng' }],
          evaluated_at: '2026-11-24T01:00:00.000Z',
          digest: 'd',
        },
      }),
    ]
    mockApi((url) => baseRoute(url, items) ?? { status: 404, body: {} })

    render(<ProposalInbox role="manager" />)
    await screen.findByText('Duyệt có chip')

    expect(screen.getByText('Cần người duyệt: Vượt ngưỡng số lượng')).toBeInTheDocument()
    expect(screen.getByText('Tiền')).toBeInTheDocument()
    expect(screen.getByText('An toàn thực phẩm')).toBeInTheDocument()
    expect(screen.getByText('Do Nguyễn Thị Lan gửi')).toBeInTheDocument()
  })

  test('shows the deep-linked proposal as not found when the server returns 404', async () => {
    mockApi((url) => {
      if (url === `/api/agent/proposals/${ID(9)}`) return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Not found' } } }
      return baseRoute(url, []) ?? { status: 404, body: {} }
    })

    render(<ProposalInbox role="manager" focusId={ID(9)} />)

    expect(await screen.findByText('Không tìm thấy đề xuất')).toBeInTheDocument()
  })

  test('a policy check that is unavailable (503) offers a retry that sends the decision again', async () => {
    const items = [makeItem({ id: ID(1), titleVi: 'Duyệt thử lại' })]
    let decisions = 0
    mockApi((url) => {
      if (url === `/api/agent/proposals/${ID(1)}/decision`) {
        decisions += 1
        if (decisions === 1) {
          return { status: 503, body: { error: { code: 'POLICY_CHECK_UNAVAILABLE', message: 'Chưa kiểm tra được với ứng dụng. Vui lòng thử lại sau.' } } }
        }
        return ok({ outcome: 'executed', result: {} })
      }
      return baseRoute(url, items) ?? { status: 404, body: {} }
    })

    render(<ProposalInbox role="manager" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Duyệt' }))

    expect(await screen.findByText('Chưa kiểm tra được với ứng dụng. Vui lòng thử lại sau.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }))

    expect(await screen.findByRole('button', { name: 'Duyệt' })).toBeInTheDocument()
    expect(decisions).toBe(2)
  })

  test('a blocked decision (409 POLICY_BLOCKED) shows the reasons as text', async () => {
    const items = [makeItem({ id: ID(1), titleVi: 'Duyệt bị chặn' })]
    mockApi((url) => {
      if (url === `/api/agent/proposals/${ID(1)}/decision`) {
        return {
          status: 409,
          body: {
            error: {
              code: 'POLICY_BLOCKED',
              message: 'Vượt hạn mức trong ngày.',
              reasons: [{ rule: 'bounds', reason_vi: 'Vượt hạn mức trong ngày.' }],
            },
          },
        }
      }
      return baseRoute(url, items) ?? { status: 404, body: {} }
    })

    render(<ProposalInbox role="manager" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Duyệt' }))

    expect(await screen.findByText('Vượt hạn mức trong ngày.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Thử lại' })).not.toBeInTheDocument()
  })
})

describe('ProposalInbox: deep link and error fixes', () => {
  test('a deep link to an auto-run proposal that already ran shows its card', async () => {
    const ran = makeItem({ id: ID(4), titleVi: 'Thông báo đã tự chạy', status: 'executed', runAt: '2026-12-01T01:00:00.000Z', canDecide: false })
    mockApi((url) => {
      if (url === `/api/agent/proposals/${ID(4)}`) return ok(ran)
      return baseRoute(url, []) ?? { status: 404, body: {} }
    })

    render(<ProposalInbox role="manager" focusId={ID(4)} />)

    expect(await screen.findByText('Thông báo đã tự chạy')).toBeInTheDocument()
    expect(screen.getByText('Đã thực hiện')).toBeInTheDocument()
  })

  test('a deep-linked card that was just decided shows no live buttons after the list reloads', async () => {
    const focused = makeItem({ id: ID(1), titleVi: 'Duyệt tiêu điểm' })
    let decided = false
    mockApi((url) => {
      if (url === `/api/agent/proposals/${ID(1)}/decision`) {
        decided = true
        return ok({ outcome: 'executed', result: {} })
      }
      if (url === `/api/agent/proposals/${ID(1)}`) return ok(decided ? { ...focused, status: 'executed' } : focused)
      if (url.startsWith('/api/agent/proposals?')) return ok(decided ? [] : [focused])
      return baseRoute(url, []) ?? { status: 404, body: {} }
    })

    render(<ProposalInbox role="manager" focusId={ID(1)} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Duyệt' }))

    await waitFor(() => expect(screen.getByText('Đã thực hiện')).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Duyệt' })).not.toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Chọn đề xuất: Duyệt tiêu điểm' })).toBeDisabled()
  })

  test('retrying a 503 on an edited approval sends the same edit', async () => {
    const item = makeItem({ id: ID(1), titleVi: 'Sửa rồi duyệt thử', editableFields: ['reason_vi'], payload: { reason_vi: 'Cần ghi 7 ngày' } })
    const bodies: { decision: string; edited_payload?: Record<string, string> }[] = []
    const message = 'Chưa kiểm tra được với ứng dụng. Vui lòng thử lại sau.'
    mockApi((url, init) => {
      if (url === `/api/agent/proposals/${ID(1)}/decision`) {
        bodies.push(JSON.parse(String(init?.body)))
        if (bodies.length === 1) return { status: 503, body: { error: { code: 'POLICY_CHECK_UNAVAILABLE', message } } }
        return ok({ outcome: 'executed', result: {} })
      }
      return baseRoute(url, [item]) ?? { status: 404, body: {} }
    })

    render(<ProposalInbox role="manager" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa rồi duyệt' }))
    fireEvent.change(screen.getByLabelText('Nội dung lý do gửi nông hộ'), { target: { value: 'Vui lòng ghi rõ 7 ngày' } })
    fireEvent.click(screen.getByRole('button', { name: 'Duyệt bản đã sửa' }))
    await waitFor(() => expect(screen.getAllByText(message).length).toBeGreaterThan(0))

    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }))
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }))

    await waitFor(() => expect(bodies).toHaveLength(2))
    expect(bodies[1]).toEqual({ decision: 'approve', edited_payload: { reason_vi: 'Vui lòng ghi rõ 7 ngày' } })
  })

  test('the batch checkbox sits inside a label, so the whole 44 px cell is the tap target', async () => {
    mockApi((url) => baseRoute(url, [makeItem({ id: ID(1), titleVi: 'Ô chọn' })]) ?? { status: 404, body: {} })

    render(<ProposalInbox role="manager" />)
    const box = await screen.findByRole('checkbox', { name: 'Chọn đề xuất: Ô chọn' })

    expect(box.closest('label')).not.toBeNull()
  })

  test('a deep-linked card stays visible when a filter would hide it', async () => {
    const focused = makeItem({ id: ID(1), titleVi: 'Tiêu điểm rủi ro thấp', risk: 'low' })
    mockApi((url) => {
      if (url === `/api/agent/proposals/${ID(1)}`) return ok(focused)
      return baseRoute(url, [focused]) ?? { status: 404, body: {} }
    })

    render(<ProposalInbox role="manager" focusId={ID(1)} />)
    await screen.findByText('Tiêu điểm rủi ro thấp')
    fireEvent.change(screen.getByLabelText('Mức rủi ro'), { target: { value: 'high' } })

    expect(screen.getByText('Tiêu điểm rủi ro thấp')).toBeInTheDocument()
  })
})
