// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

/** A plugin check gave no clean `{ok: boolean}` answer in time. Callers fail closed: never `stale`, never `allow`. */
export class AppCheckUnavailableError extends Error {
  constructor(message = 'The app check did not give a usable answer', options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'AppCheckUnavailableError'
  }
}
