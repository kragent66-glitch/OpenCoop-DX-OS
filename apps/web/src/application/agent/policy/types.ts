// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { Origin, Risk } from '@/domain/agent/proposal'
import type { Tenant } from '@/lib/api/tenant'
import type { ActionDefinition, StarterRole } from '../action-catalog'
import type { AppCheckCall, AppCheckResult } from '../app-actions/apps-actor-client'

export type PolicyRule = 'rbac' | 'food_safety' | 'money' | 'bounds' | 'plugin_checks' | 'self_approval'
export type PolicyOutcome = 'allow' | 'require_human' | 'block'

export interface PolicyVerdict {
  rule: PolicyRule
  outcome: PolicyOutcome
  reason_vi: string
}

/** What a proposal row keeps of its creation-time evaluation; `digest` hashes `verdicts` only. */
export interface StoredPolicy {
  verdicts: PolicyVerdict[]
  evaluated_at: string
  digest: string
}

export interface PolicyReason {
  rule: PolicyRule
  reason_vi: string
}

export interface PolicyInput {
  stage: 'create' | 'decide'
  definition: ActionDefinition
  payload: Record<string, unknown>
  origin: Origin
  risk: Risk
  /** The sender's live role of a user draft; null when unknown. */
  requesterRole: StarterRole | null
  requestedBy: string | null
  /** Who decides (stage `decide` only). */
  deciderId: string | null
  /** Whose live role a plugin check runs as. */
  actor: Pick<Tenant, 'userId' | 'role' | 'htxCode'>
}

export interface PolicyResult {
  verdicts: PolicyVerdict[]
  /** A plugin check gave no clean answer: the caller refuses with 503 and never marks the proposal stale. */
  checkUnavailable: boolean
  /** Decide stage: a clean `ok: false` of a plugin check; the proposal becomes stale with this reason. */
  staleReasonVi: string | null
}

export interface PolicyDeps {
  check: (call: AppCheckCall) => Promise<AppCheckResult>
}
