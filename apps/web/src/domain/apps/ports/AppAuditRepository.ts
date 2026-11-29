// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

/** The part of the resolved app caller the audit trail needs; AppCallerContext satisfies it. */
export interface AppAuditContext {
  appId: string
  htxCode: string
  actor: string
}

export interface AppAuditInput {
  op: string
  subject: string
  details: Record<string, unknown>
}

export interface AppAuditReceipt {
  eventId: string
  /** SHA-256 of the event in the audit chain, lower-case hex. */
  eventHash: string
  recordedAt: Date
}

/** Appends one event to the audit chain on behalf of an app; the cooperative and source come from the caller context. */
export interface AppAuditRepository {
  record(ctx: AppAuditContext, input: AppAuditInput): Promise<AppAuditReceipt>
}
