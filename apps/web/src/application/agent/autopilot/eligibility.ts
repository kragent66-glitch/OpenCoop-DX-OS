// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { SETTING_KEYS, type ThresholdSetting } from '@/application/agent/actions/agent-settings-update.action'
import type { ActionDefinition } from '@/application/agent/action-catalog'
import type { Evidence, Origin } from '@/domain/agent/proposal'
import type { StoredPolicy } from '@/domain/agent/policy'

export interface EligibilityConfig {
  unlockedKinds: readonly string[]
}

export interface EligibilityProposal {
  origin: Origin
  payload: Record<string, unknown>
  evidence: Evidence
  /** The verdicts stored at creation; a `require_human` one means a person decides. */
  policy?: StoredPolicy | null
}

export interface Eligibility {
  eligible: boolean
  reason: string
}

/** An eligible proposal has no blocking window: the next tick runs it (spec §4.3 drops the medium, high, money and strategy windows). */
export function windowFor(_definition: Pick<ActionDefinition, 'kind' | 'risk' | 'money'>): number {
  return 0
}

type ThresholdTable = Record<string, ThresholdSetting>

function currentThresholds(evidence: Evidence): Record<string, unknown> {
  const row = evidence.rows.find((r) => r.table === 'agent_settings')
  return (row?.values?.thresholds as Record<string, unknown> | undefined) ?? {}
}

/** True only when every change moves the agent in its stricter direction (or keeps the value); an unknown key fails. */
function onlyTightens(payload: Record<string, unknown>, current: Record<string, unknown>): boolean {
  const agent = payload.agent as string
  const thresholds = (payload.thresholds ?? {}) as Record<string, number>
  const keys = Object.keys(thresholds)
  if (keys.length === 0) return typeof payload.schedule === 'string'
  if (agent === 'digest') return false
  const defined = (SETTING_KEYS as Record<string, { thresholds?: ThresholdTable }>)[agent]?.thresholds
  if (!defined) return false
  return keys.every((key) => {
    const setting = defined[key]
    if (!setting || setting.decimal) return false // a decimal setting is changed by a person, not on its own
    const from = Number(current[key] ?? setting.defaultValue)
    const to = thresholds[key]
    return setting.stricter === 'lower' ? to <= from : to >= from
  })
}

/**
 * Whether a proposal may run on its own (spec §4.3, the one place). Pure: the mode itself is checked by the caller.
 * Only an agent proposal of a low-risk, `auto` kind that is not money, not food safety and has no `require_human`
 * verdict, and that a manager may decide. `unlockable` and `never` kinds are never eligible.
 */
export function autoEligibility(
  proposal: EligibilityProposal,
  definition: ActionDefinition,
  // Kept for the callers' signature: the unlocked kinds no longer open anything.
  _config: EligibilityConfig,
  /** The cooperative's stored thresholds of the agent; the tick passes them so the run never trusts the evidence alone. */
  liveThresholds?: Record<string, unknown>
): Eligibility {
  if (proposal.origin !== 'agent') return { eligible: false, reason: 'origin_user' }
  if (definition.risk !== 'low') return { eligible: false, reason: 'not_low' }
  if (definition.money) return { eligible: false, reason: 'money' }
  if (definition.foodSafety) return { eligible: false, reason: 'food_safety' }
  if (proposal.policy?.verdicts.some((v) => v.outcome === 'require_human')) return { eligible: false, reason: 'require_human' }
  if (definition.autonomy !== 'auto') return { eligible: false, reason: 'never' }
  if (!definition.approverRoles.includes('manager')) return { eligible: false, reason: 'manager_cannot_decide' }
  if (
    definition.kind === 'agent.settings.update' &&
    !onlyTightens(proposal.payload, liveThresholds ?? currentThresholds(proposal.evidence))
  ) {
    return { eligible: false, reason: 'loosens_setting' }
  }
  if (definition.kind === 'strategy.adopt') {
    // The plan row's values carry its warnings; their hash is checked at creation and against the stored row before a
    // run, so without them the warnings cannot be read and a person decides (test 37).
    const warnings = proposal.evidence.rows.find((r) => r.table === 'strategy_plans')?.values?.warnings
    if (!Array.isArray(warnings) || warnings.length > 0) return { eligible: false, reason: 'rule_warning' }
  }
  if (definition.kind === 'journal.approve') {
    const warnings = proposal.payload.warnings
    if (Array.isArray(warnings) && warnings.length > 0) return { eligible: false, reason: 'rule_warning' }
  }
  return { eligible: true, reason: 'ok' }
}

/** The shadow value written for every proposal to feed the probation: what the rule would say with the mode on. */
export function shadowEligibility(proposal: EligibilityProposal, definition: ActionDefinition): boolean {
  return autoEligibility(proposal, definition, { unlockedKinds: [] }).eligible
}
