/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { isBatchEligible, policyDigest } from '@/application/agent/policy'
import type { StoredPolicy } from '@/application/agent/policy'

const stored = (outcome: 'allow' | 'require_human' | 'block'): StoredPolicy => ({
  verdicts: [{ rule: 'money', outcome, reason_vi: 'x' }],
  evaluated_at: '2026-12-01T00:00:00.000Z',
  digest: 'd',
})

describe('isBatchEligible truth table', () => {
  const plain = { money: false, foodSafety: false }
  it.each([
    ['low, plain, no policy', plain, { risk: 'low' as const, policy: null }, true],
    ['medium, plain, undefined policy', plain, { risk: 'medium' as const }, true],
    ['medium, allow verdict', plain, { risk: 'medium' as const, policy: stored('allow') }, true],
    ['high', plain, { risk: 'high' as const, policy: null }, false],
    ['money', { money: true, foodSafety: false }, { risk: 'low' as const, policy: null }, false],
    ['food safety', { money: false, foodSafety: true }, { risk: 'low' as const, policy: null }, false],
    ['require_human verdict', plain, { risk: 'low' as const, policy: stored('require_human') }, false],
    ['definition flags missing', {}, { risk: 'low' as const, policy: null }, true],
  ])('%s', (_name, definition, proposal, expected) => {
    expect(isBatchEligible(definition, proposal)).toBe(expected)
  })
})

describe('policyDigest', () => {
  it('is a stable SHA-256 hex of the verdicts and changes with them', () => {
    const a = [{ rule: 'money' as const, outcome: 'require_human' as const, reason_vi: 'Tiền' }]
    expect(policyDigest(a)).toMatch(/^[0-9a-f]{64}$/)
    expect(policyDigest(a)).toBe(policyDigest([{ ...a[0] }]))
    expect(policyDigest(a)).not.toBe(policyDigest([{ ...a[0], outcome: 'allow' }]))
  })
})
