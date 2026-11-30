// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { Origin, Risk } from '@/domain/agent/proposal'
import type { Tenant } from '@/lib/api/tenant'
import type { ActionDefinition, StarterRole } from '../action-catalog'
import type { AppCheckCall, AppCheckResult } from '../app-actions/apps-actor-client'

import type { PolicyOutcome, PolicyReason, PolicyRule, PolicyVerdict, StoredPolicy } from '@/domain/agent/policy'

export type { PolicyOutcome, PolicyReason, PolicyRule, PolicyVerdict, StoredPolicy }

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
