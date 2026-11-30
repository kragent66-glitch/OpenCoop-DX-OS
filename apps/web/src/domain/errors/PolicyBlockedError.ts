// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { PolicyReason } from '@/application/agent/policy/types'
import { ValidationError } from './ValidationError'

/** A draft the policy refuses at creation: answered 400 with the reasons. */
export class PolicyBlockedError extends ValidationError {
  constructor(readonly reasons: PolicyReason[]) {
    super(reasons[0]?.reason_vi ?? 'Chính sách không cho phép việc này.', 'POLICY_BLOCKED')
    this.name = 'PolicyBlockedError'
  }
}
