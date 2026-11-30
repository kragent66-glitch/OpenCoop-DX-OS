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

/** One event an app wrote, as the chain stores it; hashes are lower-case hex. */
export interface AppAuditEvent {
  eventId: string
  op: string
  subject: string
  details: Record<string, unknown>
  actor: string
  recordedAt: Date
  eventHash: string
  prevHash: string
}

export interface AppAuditEventList {
  /** Newest first. */
  events: AppAuditEvent[]
  /** The hash chain from the start through the newest listed event is intact (true when nothing is listed). */
  chainIntact: boolean
}

/** Appends one event to the audit chain on behalf of an app; the cooperative and source come from the caller context. */
export interface AppAuditRepository {
  record(ctx: AppAuditContext, input: AppAuditInput): Promise<AppAuditReceipt>
  /** Only events of this app (source app:<id>) for this cooperative and subject; never another app's or cooperative's. */
  list(ctx: Pick<AppAuditContext, 'appId' | 'htxCode'>, subject: string, limit: number): Promise<AppAuditEventList>
}
