/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ActionDefinition } from '@/application/agent/action-catalog'
import { evaluateProposalPolicy } from '@/application/agent/policy/evaluate-policy'
import type { PolicyInput } from '@/application/agent/policy/types'
import { AppCheckUnavailableError } from '@/application/agent/app-actions/AppCheckUnavailableError'

const actor = { userId: 'u1', role: 'manager' as const, htxCode: 'ST' }

function definition(overrides: Partial<ActionDefinition> = {}): ActionDefinition {
  return {
    kind: 'app.shrimp-farm.record_feeding',
    titleVi: 'Ghi cho ăn',
    risk: 'medium',
    approverRoles: ['manager'],
    origins: ['agent', 'user'],
    autonomy: 'auto',
    channels: ['web', 'telegram'],
    editableFields: [],
    humanOnlyFields: [],
    subjectTable: null,
    repeatAfterHours: 24,
    expiresAfterHours: 72,
    guardrails: {
      appId: 'shrimp-farm',
      checksPath: '/agent/checks',
      bounds: { amount_kg: { max: 200, reasonVi: 'Lượng cho ăn tối đa 200 kg một lần.' } },
      checks: ['pond_active'],
    },
    ...overrides,
  } as ActionDefinition
}

function input(overrides: Partial<PolicyInput> = {}): PolicyInput {
  return {
    stage: 'create',
    definition: definition(),
    payload: { pond_code: 'A1', amount_kg: 20 },
    origin: 'user',
    risk: 'medium',
    requesterRole: 'farmer',
    requestedBy: 'u9',
    deciderId: null,
    actor,
    ...overrides,
  }
}

const okCheck = jest.fn(async () => ({ ok: true, reasonVi: '' }))
const rules = (verdicts: { rule: string; outcome: string }[], outcome: string) => verdicts.filter((v) => v.outcome === outcome).map((v) => v.rule)

beforeEach(() => okCheck.mockClear())

describe('evaluateProposalPolicy', () => {
  describe('rbac', () => {
    const starters = { starters: ['farmer', 'officer'] as const }
    it('allows a user draft from a starter role', async () => {
      const result = await evaluateProposalPolicy(input({ definition: definition(starters) }), { check: okCheck })
      expect(rules(result.verdicts, 'block')).toEqual([])
      expect(result.verdicts.map((v) => v.rule)).toContain('rbac')
    })
    it('blocks a user draft from another role, and from an unknown role', async () => {
      for (const requesterRole of ['accountant', null] as const) {
        const result = await evaluateProposalPolicy(input({ definition: definition(starters), requesterRole }), { check: okCheck })
        expect(rules(result.verdicts, 'block')).toEqual(['rbac'])
      }
    })
    it('does not apply to an agent draft, nor to an action without starters', async () => {
      const agent = await evaluateProposalPolicy(input({ origin: 'agent', definition: definition(starters), requesterRole: null }), { check: okCheck })
      const none = await evaluateProposalPolicy(input({ requesterRole: null }), { check: okCheck })
      expect(agent.verdicts.map((v) => v.rule)).not.toContain('rbac')
      expect(none.verdicts.map((v) => v.rule)).not.toContain('rbac')
    })
    it('judges the stored sender role again at decide', async () => {
      const result = await evaluateProposalPolicy(input({ stage: 'decide', definition: definition(starters), requesterRole: 'accountant', deciderId: 'm1' }), { check: okCheck })
      expect(rules(result.verdicts, 'block')).toEqual(['rbac'])
    })
  })

  describe('food_safety and money', () => {
    it('require a person at create and at decide', async () => {
      for (const stage of ['create', 'decide'] as const) {
        const food = await evaluateProposalPolicy(input({ stage, definition: definition({ foodSafety: true }) }), { check: okCheck })
        const money = await evaluateProposalPolicy(input({ stage, definition: definition({ money: true }) }), { check: okCheck })
        expect(rules(food.verdicts, 'require_human')).toEqual(['food_safety'])
        expect(rules(money.verdicts, 'require_human')).toEqual(['money'])
      }
    })
    it('say nothing for an ordinary action', async () => {
      const result = await evaluateProposalPolicy(input(), { check: okCheck })
      expect(rules(result.verdicts, 'require_human')).toEqual([])
    })
  })

  describe('bounds', () => {
    it('blocks a value over the maximum with the plugin reason, at create and at decide', async () => {
      for (const stage of ['create', 'decide'] as const) {
        const result = await evaluateProposalPolicy(input({ stage, payload: { pond_code: 'A1', amount_kg: 250 } }), { check: okCheck })
        expect(result.verdicts.filter((v) => v.outcome === 'block')).toEqual([
          { rule: 'bounds', outcome: 'block', reason_vi: 'Lượng cho ăn tối đa 200 kg một lần.' },
        ])
      }
    })
    it('blocks under the minimum and allows the edges', async () => {
      const def = definition({ guardrails: { appId: 'a', checksPath: null, bounds: { amount_kg: { min: 1, max: 200, reasonVi: 'x' } }, checks: [] } })
      const at = (amount_kg: number) => evaluateProposalPolicy(input({ definition: def, payload: { amount_kg } }), { check: okCheck })
      expect(rules((await at(0)).verdicts, 'block')).toEqual(['bounds'])
      expect(rules((await at(1)).verdicts, 'block')).toEqual([])
      expect(rules((await at(200)).verdicts, 'block')).toEqual([])
    })
  })

  describe('plugin_checks', () => {
    it('runs for a user draft at create and passes the flat payload and actor', async () => {
      await evaluateProposalPolicy(input({ payload: { pond_code: 'A1', amount_kg: 20, _labels: { a: 'b' } } }), { check: okCheck })
      expect(okCheck).toHaveBeenCalledWith({
        appId: 'shrimp-farm',
        checksPath: '/agent/checks',
        name: 'pond_active',
        payload: { pond_code: 'A1', amount_kg: 20 },
        actor,
      })
    })
    it('does not run for an agent draft at create', async () => {
      await evaluateProposalPolicy(input({ origin: 'agent' }), { check: okCheck })
      expect(okCheck).not.toHaveBeenCalled()
    })
    it('runs at decide for any origin', async () => {
      await evaluateProposalPolicy(input({ stage: 'decide', origin: 'agent', deciderId: 'm1' }), { check: okCheck })
      expect(okCheck).toHaveBeenCalledTimes(1)
    })
    it('ok false at create is a block with the app reason', async () => {
      const result = await evaluateProposalPolicy(input(), { check: async () => ({ ok: false, reasonVi: 'Ao A1 đã ngừng nuôi.' }) })
      expect(result.verdicts.filter((v) => v.outcome === 'block')).toEqual([{ rule: 'plugin_checks', outcome: 'block', reason_vi: 'Ao A1 đã ngừng nuôi.' }])
    })
    it('ok false at decide is a stale reason, not a block', async () => {
      const result = await evaluateProposalPolicy(input({ stage: 'decide', deciderId: 'm1' }), { check: async () => ({ ok: false, reasonVi: 'Ao A1 đã ngừng nuôi.' }) })
      expect(result.staleReasonVi).toBe('Ao A1 đã ngừng nuôi.')
      expect(rules(result.verdicts, 'block')).toEqual([])
      expect(result.checkUnavailable).toBe(false)
    })
    it('a check that cannot answer is unavailable, never stale (Review Focus 2)', async () => {
      for (const stage of ['create', 'decide'] as const) {
        const result = await evaluateProposalPolicy(input({ stage, deciderId: 'm1' }), { check: async () => { throw new AppCheckUnavailableError() } })
        expect(result.checkUnavailable).toBe(true)
        expect(result.staleReasonVi).toBeNull()
        expect(rules(result.verdicts, 'allow')).not.toContain('plugin_checks')
      }
    })
    it('a clean no and a missing answer together: the no wins as stale', async () => {
      const def = definition({ guardrails: { appId: 'a', checksPath: '/c', bounds: {}, checks: ['one', 'two'] } })
      const check = jest.fn(async (call: { name: string }) => {
        if (call.name === 'one') throw new AppCheckUnavailableError()
        return { ok: false, reasonVi: 'Không' }
      })
      const result = await evaluateProposalPolicy(input({ stage: 'decide', definition: def, deciderId: 'm1' }), { check })
      expect(result.staleReasonVi).toBe('Không')
      expect(result.checkUnavailable).toBe(true)
    })
    it('is not asked when a bound already blocks', async () => {
      await evaluateProposalPolicy(input({ payload: { amount_kg: 999 } }), { check: okCheck })
      expect(okCheck).not.toHaveBeenCalled()
    })
    it('is skipped for an app without a checks path', async () => {
      const def = definition({ guardrails: { appId: 'a', checksPath: null, bounds: {}, checks: ['x'] } })
      await evaluateProposalPolicy(input({ definition: def }), { check: okCheck })
      expect(okCheck).not.toHaveBeenCalled()
    })
  })

  describe('self_approval', () => {
    // Task 5a turned the rule on; the blocking cases are in intake/self-approval.test.ts.
    it('lets the sender approve their own low risk draft', async () => {
      const result = await evaluateProposalPolicy(input({ stage: 'decide', risk: 'low', requestedBy: 'm1', deciderId: 'm1' }), { check: okCheck })
      expect(rules(result.verdicts, 'block')).toEqual([])
      expect(result.verdicts.find((v) => v.rule === 'self_approval')?.outcome).toBe('allow')
    })
    it('is not part of creation', async () => {
      const result = await evaluateProposalPolicy(input(), { check: okCheck })
      expect(result.verdicts.map((v) => v.rule)).not.toContain('self_approval')
    })
  })
})
