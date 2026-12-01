/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { capAlert, proposalText, TELEGRAM_TEXT } from '@/application/telegram/messages'
import type { Proposal } from '@/domain/agent/proposal'

const base = {
  id: 'p', htxCode: 'TC', kind: 'journal.approve', reasonVi: 'Nhật ký sạch', expiresAt: new Date('2026-12-02T03:00:00Z'),
} as Proposal

describe('policy chips on the Telegram card', () => {
  it('adds one line per stored require_human verdict and nothing for allow verdicts', () => {
    const text = proposalText(
      { ...base, policy: { verdicts: [{ rule: 'food_safety', outcome: 'require_human', reason_vi: 'Liên quan an toàn thực phẩm.' }, { rule: 'bounds', outcome: 'allow', reason_vi: 'ok' }], evaluated_at: 'e', digest: 'd' } },
      'Duyệt nhật ký',
      ['Dòng 1']
    )
    expect(text).toContain('Cần người duyệt: Liên quan an toàn thực phẩm.')
    expect(text).not.toContain('ok')
  })

  it('leaves the card as before for a NULL or missing policy', () => {
    const plain = proposalText(base, 'Duyệt nhật ký', ['Dòng 1'])
    expect(proposalText({ ...base, policy: null }, 'Duyệt nhật ký', ['Dòng 1'])).toBe(plain)
    expect(plain).not.toContain('Cần người duyệt')
  })
})

describe('campaignApproved text', () => {
  const counts = { executed: 1, waitingHigh: 1, forwarded: 0, failed: 0 }
  it('mentions the one-by-one items only when there are some', () => {
    expect(TELEGRAM_TEXT.campaignApproved(counts)).not.toContain('từng cái')
    expect(TELEGRAM_TEXT.campaignApproved({ ...counts, waitingSingle: 2 })).toContain('2 việc cần duyệt từng cái')
  })
})

describe('alert texts', () => {
  it('capAlert leaves a short text and cuts a long one at a word boundary with an ellipsis, within 200 characters', () => {
    expect(capAlert('ngắn')).toBe('ngắn')
    const long = TELEGRAM_TEXT.policyBlocked(['từ '.repeat(100)])
    expect(long.length).toBeLessThanOrEqual(200)
    expect(long.endsWith('…')).toBe(true)
    expect(long.endsWith(' …')).toBe(false)
    expect(capAlert('x'.repeat(300)).length).toBe(200)
  })
  it('the stale text carries the plugin reason', () => {
    expect(TELEGRAM_TEXT.staleWith('Ao A1 đã ngừng nuôi.')).toContain('Ao A1 đã ngừng nuôi.')
    expect(TELEGRAM_TEXT.staleWith('y'.repeat(400)).length).toBeLessThanOrEqual(200)
  })
})
