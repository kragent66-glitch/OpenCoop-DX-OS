// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { DomainError } from './DomainError'

/** A plugin check gave no clean answer: answered 503, the proposal stays as it was. */
export class PolicyCheckUnavailableError extends DomainError {
  readonly code = 'POLICY_CHECK_UNAVAILABLE'
  constructor(message = 'Chưa kiểm tra được với ứng dụng. Vui lòng thử lại sau.') {
    super(message)
    this.name = 'PolicyCheckUnavailableError'
  }
}
