// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ActionDefinition } from '../action-catalog'
import type { Risk } from '@/domain/agent/proposal'
import { canonicalJson, sha256Hex } from '@/domain/agent/evidence'
import type { PolicyVerdict, StoredPolicy } from './types'

export function policyDigest(verdicts: readonly PolicyVerdict[]): string {
  return sha256Hex(canonicalJson(verdicts))
}

/**
 * One rule for `POST /batch-decision` and "approve the campaign": high risk, money, food safety or a stored
 * `require_human` verdict wait for a person, one by one. A NULL policy (a row from before 1.34.0) has no verdicts.
 */
export function isBatchEligible(
  definition: Pick<ActionDefinition, 'money' | 'foodSafety'>,
  proposal: { risk: Risk; policy?: StoredPolicy | null }
): boolean {
  if (proposal.risk === 'high' || definition.money === true || definition.foodSafety === true) return false
  return !(proposal.policy?.verdicts ?? []).some((v) => v.outcome === 'require_human')
}
