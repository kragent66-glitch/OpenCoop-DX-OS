// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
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
