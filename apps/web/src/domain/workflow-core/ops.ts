// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

/** The fixed core operations an n8n workflow of a plugin may call; the list is also the enum of `workflows[].ops` in manifest.schema.json. */
export const WORKFLOW_CORE_OPS = ['care.nudge_staff', 'care.feedback_request', 'care.handoff_notify', 'care.daily_digest', 'care.demand_signals'] as const
export type WorkflowCoreOp = (typeof WORKFLOW_CORE_OPS)[number]

export function isWorkflowCoreOp(value: string): value is WorkflowCoreOp {
  return (WORKFLOW_CORE_OPS as readonly string[]).includes(value)
}

/** The two operations a schedule may start without a cooperative in the body: they run for every cooperative with care on. */
export const SCHEDULED_OPS: readonly WorkflowCoreOp[] = ['care.daily_digest', 'care.demand_signals']

/** The marker `care.feedback_request` leaves for a session it asked; kept in the same table as the runs. */
export const FEEDBACK_ASKED_OP = 'care.feedback_asked'

/** The ops that react to one outbox event: they must name an event that exists, and they run once per event. */
export const EVENT_OPS: readonly WorkflowCoreOp[] = ['care.nudge_staff', 'care.handoff_notify', 'care.feedback_request']

/** A row of `core.outbox` as the dispatcher sent it to n8n. */
export interface OutboxEventFacts {
  topic: string
  htxCode: string | null
  subject: string | null
  payload: Record<string, unknown>
}

/** One run of an operation: at most one per key, which is what makes a redelivered event harmless. `day` is the Vietnam calendar day. */
export interface WorkflowRunKey {
  op: string
  htxCode: string
  subject: string
  day: string
}

export interface CareSessionFacts {
  id: string
  status: 'open' | 'handed_off' | 'closed'
  channel: 'telegram' | 'zalo' | 'web'
  externalUserId: string
  assignedTo: string | null
  lastMessageAt: Date
  /** Who wrote the last message; a session is waiting for staff while it is the customer. */
  lastRole: 'user' | 'assistant' | 'staff' | null
}

export interface DayDigest {
  sessions: number
  waiting: number
  /** At most five short lines taken from `summary_parts` of the sessions with news today. */
  lines: string[]
}

export interface DemandSignals {
  products: { name: string; count: number }[]
  intents: { name: string; count: number }[]
}

export interface WorkflowCoreStore {
  /** True when this call made the run; false when it already existed (a duplicate). */
  claim(key: WorkflowRunKey): Promise<boolean>
  release(key: WorkflowRunKey): Promise<void>
  /** Cooperatives whose `customer_care` switch is on. */
  careHtxCodes(): Promise<string[]>
  /** A customer session of this cooperative (sales or cs), or null. */
  careSession(htxCode: string, sessionId: string): Promise<CareSessionFacts | null>
  /** The `core.outbox` row with this id, or null. */
  findEvent(eventId: number): Promise<OutboxEventFacts | null>
  /** True when any session of this customer (channel and external id) in this cooperative has `care_opt_out`. */
  customerOptedOut(htxCode: string, channel: string, externalUserId: string): Promise<boolean>
  /** True when `care.feedback_request` has already asked this session (on any day). */
  wasAsked(htxCode: string, sessionId: string): Promise<boolean>
  /** The cooperative's name, or null when it has none. */
  htxName(htxCode: string): Promise<string | null>
  /** The roles the person holds in this cooperative (`htx_memberships`); empty when unknown. */
  memberRoles(htxCode: string, userId: string): Promise<string[]>
  dayDigest(htxCode: string, since: Date): Promise<DayDigest>
  demandSignals(htxCode: string, since: Date): Promise<DemandSignals>
}
