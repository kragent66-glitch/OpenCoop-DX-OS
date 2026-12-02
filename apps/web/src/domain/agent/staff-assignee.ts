// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

export type AssigneeKind = 'user' | 'roster'

const USER_PREFIX = 'user:'

/** `user:<id>` is a web user; anything else is the staff app's `staff_ref`. The roster refuses a `staff_ref` that starts with `user:`. */
export function parseAssigneeRef(ref: string): { kind: AssigneeKind; ref: string } {
  return ref.startsWith(USER_PREFIX) ? { kind: 'user', ref: ref.slice(USER_PREFIX.length) } : { kind: 'roster', ref }
}

export function formatAssigneeRef(kind: AssigneeKind, ref: string): string {
  return kind === 'user' ? `${USER_PREFIX}${ref}` : ref
}

export const isUserAssigneeRef = (ref: string): boolean => ref.startsWith(USER_PREFIX)
