// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { PolicyDeps, PolicyInput, PolicyResult, PolicyVerdict } from './types'

const allow = (rule: PolicyVerdict['rule'], reason_vi: string): PolicyVerdict => ({ rule, outcome: 'allow', reason_vi })

function primitives(payload: Record<string, unknown>): Record<string, string | number | boolean> {
  const flat: Record<string, string | number | boolean> = {}
  for (const [key, value] of Object.entries(payload)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') flat[key] = value
  }
  return flat
}

function ruleVerdicts(input: PolicyInput): PolicyVerdict[] {
  const { definition, payload } = input
  const verdicts: PolicyVerdict[] = []

  if (input.origin === 'user' && definition.starters) {
    const permitted = input.requesterRole !== null && definition.starters.includes(input.requesterRole)
    verdicts.push(
      permitted
        ? allow('rbac', 'Vai của người gửi được phép tạo bản nháp này.')
        : { rule: 'rbac', outcome: 'block', reason_vi: 'Vai của người gửi không được phép tạo việc này.' }
    )
  }
  if (definition.foodSafety) {
    verdicts.push({ rule: 'food_safety', outcome: 'require_human', reason_vi: 'Liên quan an toàn thực phẩm, cần người duyệt.' })
  }
  if (definition.money) {
    verdicts.push({ rule: 'money', outcome: 'require_human', reason_vi: 'Liên quan tiền, cần người duyệt.' })
  }
  for (const [field, bound] of Object.entries(definition.guardrails?.bounds ?? {})) {
    const value = payload[field]
    if (typeof value !== 'number') continue
    const outside = (bound.min !== undefined && value < bound.min) || (bound.max !== undefined && value > bound.max)
    verdicts.push(outside ? { rule: 'bounds', outcome: 'block', reason_vi: bound.reasonVi } : allow('bounds', `Trường ${field} nằm trong ngưỡng.`))
  }
  // A sender approves their own draft only when it is low risk and touches neither money nor food safety (spec §4.2).
  if (input.stage === 'decide' && input.origin === 'user') {
    const own = input.deciderId !== null && input.deciderId === input.requestedBy
    const harmless = input.risk === 'low' && !definition.money && !definition.foodSafety
    verdicts.push(
      own && !harmless
        ? { rule: 'self_approval', outcome: 'block', reason_vi: 'Việc này cần người khác duyệt, bạn không tự duyệt được.' }
        : allow('self_approval', own ? 'Việc rủi ro thấp, người gửi được tự duyệt.' : 'Người duyệt khác người gửi.')
    )
  }
  return verdicts
}

/**
 * The policy of one proposal at creation or decision (spec §4.2). No LLM. A plugin check that gives no clean answer sets
 * `checkUnavailable` and never `staleReasonVi`; at decide a clean `ok: false` sets `staleReasonVi`, at create it is a block.
 */
export async function evaluateProposalPolicy(input: PolicyInput, deps: PolicyDeps): Promise<PolicyResult> {
  const verdicts = ruleVerdicts(input)
  const result: PolicyResult = { verdicts, checkUnavailable: false, staleReasonVi: null }

  const guardrails = input.definition.guardrails
  const checks = guardrails?.checks ?? []
  const runChecks = checks.length > 0 && guardrails?.checksPath && (input.stage === 'decide' || input.origin === 'user')
  // A block already refuses the decision, so the plugin is not asked.
  if (!runChecks || verdicts.some((v) => v.outcome === 'block')) return result

  for (const name of checks) {
    try {
      const answer = await deps.check({
        appId: guardrails.appId,
        checksPath: guardrails.checksPath!,
        name,
        payload: primitives(input.payload),
        actor: input.actor,
      })
      if (answer.ok) {
        verdicts.push(allow('plugin_checks', `Kiểm tra ${name} đạt.`))
      } else if (input.stage === 'create') {
        verdicts.push({ rule: 'plugin_checks', outcome: 'block', reason_vi: answer.reasonVi || `Kiểm tra ${name} không đạt.` })
      } else {
        result.staleReasonVi ??= answer.reasonVi || `Kiểm tra ${name} không đạt.`
      }
    } catch {
      result.checkUnavailable = true
    }
  }
  return result
}
