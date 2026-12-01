/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ActionDefinition } from '@/application/agent/action-catalog'
import { evaluateProposalPolicy } from '@/application/agent/policy/evaluate-policy'
import type { PolicyInput } from '@/application/agent/policy/types'

const def = (extra: Partial<ActionDefinition> = {}) =>
  ({ kind: 'app.x.y', titleVi: 'Y', risk: 'low', approverRoles: ['manager'], origins: ['user'], autonomy: 'auto', channels: ['web'], editableFields: [], humanOnlyFields: [], subjectTable: null, repeatAfterHours: 24, expiresAfterHours: 72, ...extra }) as ActionDefinition

const input = (over: Partial<PolicyInput> = {}, extra: Partial<ActionDefinition> = {}): PolicyInput => ({
  stage: 'decide',
  definition: def(extra),
  payload: {},
  origin: 'user',
  risk: 'low',
  requesterRole: 'manager',
  requestedBy: 'm1',
  deciderId: 'm1',
  actor: { userId: 'm1', role: 'manager', htxCode: 'ST' },
  ...over,
})
const check = jest.fn()
const selfVerdict = async (i: PolicyInput) => (await evaluateProposalPolicy(i, { check })).verdicts.find((v) => v.rule === 'self_approval')

describe('self_approval', () => {
  it('a low risk draft without money or food safety may be approved by its sender', async () => {
    expect((await selfVerdict(input()))?.outcome).toBe('allow')
  })
  it.each([
    ['medium risk', { risk: 'medium' as const }, {}],
    ['high risk', { risk: 'high' as const }, {}],
    ['money', {}, { money: true }],
    ['food safety', {}, { foodSafety: true }],
  ])('%s is blocked when the sender approves it', async (_name, over, extra) => {
    const verdict = await selfVerdict(input(over, extra))
    expect(verdict).toMatchObject({ rule: 'self_approval', outcome: 'block' })
    expect(verdict?.reason_vi).toMatch(/tự duyệt|người khác/i)
  })
  it('another approver is always allowed', async () => {
    expect((await selfVerdict(input({ deciderId: 'm2', risk: 'high' }, { money: true })))?.outcome).toBe('allow')
  })
  it('an agent proposal has no self-approval rule', async () => {
    expect(await selfVerdict(input({ origin: 'agent', requestedBy: null, deciderId: 'm1' }))).toBeUndefined()
  })
})
