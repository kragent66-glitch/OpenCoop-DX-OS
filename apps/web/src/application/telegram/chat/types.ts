// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Shared shapes of the Telegram assistant (M5 plan, contracts C5-C7): the engine runs tools and actions it only knows
// through these types, and the tools and actions never see Telegram.
import type { z } from 'zod'
import type { Risk } from '@/domain/agent/proposal'
import type { Tenant } from '@/lib/api/tenant'

// Telegram keeps the three original roles (the multi-role work does not reach it).
export type ChatRole = 'manager' | 'officer' | 'farmer'
type ChatTenant = Tenant & { role: ChatRole }

/** The linked person for one update: role, cooperative and enabled flag read live from Keycloak, never from the link. */
export interface ChatUser {
  tenant: ChatTenant
  userName: string
  /** The farmer's household; null for officers and managers. */
  householdId: string | null
  telegramUserId: string
  chatId: number
  /**
   * The packs the cooperative has enabled, read with the user. The resolver always sets it; a user built without it
   * (tests) is not limited. Entries with a `pack` run only when it is listed.
   */
  packs?: readonly string[]
}

/** A read answer. The engine appends `Nguồn: <source>`, so `lines` holds at most 7 lines. */
export interface ChatReply {
  lines: string[]
  source: string
  /** Open proposals the engine then sends to this chat with their approve and reject buttons (tool `pending`). */
  proposalIds?: string[]
  /** The engine adds the Nghe button under this answer (tool `bulletin`). */
  listen?: boolean
}

/** What A7 may fill in for a tool or an action; `name` equals the step slot for actions. */
export interface ArgHint {
  name: string
  type: 'string' | 'integer' | 'number' | 'enum'
  values?: readonly string[]
  descriptionVi: string
}

export const TOOL_NAMES = [
  'today',
  'pending',
  'weather',
  'market',
  'bulletin',
  'notifications',
  'journal',
  'harvest_schedule',
  'parcels',
  'lots',
  'nearby',
  // Issue #80 read tools (plan C1).
  'search',
  'certificate',
  'soil',
  'photo',
  'households',
  'members',
  'diseases',
  'profile',
  'documents',
  'partners',
] as const
export type ToolName = (typeof TOOL_NAMES)[number]

/** A tool or action of tea work is listed (to the assistant) only for a cooperative with this pack; no `pack` means every cooperative. */
export type ChatPack = 'tea-core'

export interface ChatTool {
  name: ToolName
  pack?: ChatPack
  titleVi: string
  roles: readonly ChatRole[]
  /** `METHOD /api/...` rows of the chat-read group of the coverage table that this tool answers from. */
  routes: readonly string[]
  args: readonly ArgHint[]
  run(user: ChatUser, args: Record<string, unknown>, now: Date): Promise<ChatReply>
}

export const ACTION_NAMES = [
  'journal.create',
  'disease.report',
  'journal.batch_approve',
  'harvest.approve',
  'journal.edit',
  'journal.delete',
  'disease.review',
  'round.start',
  'harvest.schedule',
  'lot.create',
  'lot.export_qr',
  'notification.announce',
  'notification.read',
  'notification.clear',
  'member.approve',
  'member.remove',
  'profile.edit',
  'household.add',
  'household.edit',
  'parcel.delete',
] as const
export type ActionName = (typeof ACTION_NAMES)[number]
/** A plugin action reached by sentence only: `app.<app id>.<action>`. */
export type AppActionKind = `app.${string}`

export interface Choice {
  value: string
  label: string
}

type FlowState = Record<string, unknown>

interface StepBase {
  slot: string
  promptVi: string
  /** Skip this step when it returns false for the answers so far. */
  when?(state: FlowState): boolean
}

/** Up to 8 choices are buttons; more become a typed answer matched against the labels, ignoring case and marks. */
export interface ChoiceStep extends StepBase {
  kind: 'choice'
  choices(user: ChatUser, state: FlowState): Promise<Choice[]>
}

export interface TextStep extends StepBase {
  kind: 'text'
  maxLength: number
  minLength?: number
}

export interface IntegerStep extends StepBase {
  kind: 'integer'
  min: number
  max: number
  /** The plugin's reason, sent instead of the generic range text when a typed number is outside `bound`. */
  boundsReasonVi?: string
  bound?: { min?: number; max?: number }
}

/** A decimal answer with at most two decimals (a comma is accepted). */
export interface NumberStep extends StepBase {
  kind: 'number'
  min: number
  max: number
  boundsReasonVi?: string
  bound?: { min?: number; max?: number }
}

/** The engine stores the photo at `photoKey(user)` and puts that key in the slot. */
export interface PhotoStep extends StepBase {
  kind: 'photo'
  optional: boolean
  photoKey(user: ChatUser, mimeType?: 'image/jpeg' | 'image/png'): string
}

export type FlowStep = ChoiceStep | TextStep | IntegerStep | NumberStep | PhotoStep

export interface PhotoStore {
  put(key: string, bytes: Buffer, mimeType: 'image/jpeg' | 'image/png'): Promise<void>
  get(key: string): Promise<Buffer>
  /** Removes a stored photo; used for photos whose card was cancelled or whose flow was dropped. */
  delete(key: string): Promise<void>
}

export interface ChatActionDeps {
  photos: PhotoStore
}

/** What the engine knows about the flow when it runs the action. */
export interface ExecuteMeta {
  /** `telegram:<chat_id>:<message_id>` of the message that started the flow (plugin actions). */
  sourceRef?: string
  /** The action sets it when nothing was done (a repeat), so the engine writes no "executed" audit event. */
  skipAudit?: boolean
  /** The photo the sender attached (plugin actions): a key under `intake/<htx>/`. */
  photoKey?: string
}

export interface ChatAction<P extends Record<string, unknown> = Record<string, unknown>> {
  name: ActionName | AppActionKind
  pack?: ChatPack
  titleVi: string
  risk: Risk
  roles: readonly ChatRole[]
  /** `METHOD /api/...` rows of the chat-confirm group that this action performs. */
  routes: readonly string[]
  args: readonly ArgHint[]
  /**
   * What an intent's args fill: `slots` answer steps, `extra` goes straight into the flow state (fields with no step).
   * Absent: the args are cut down to `args` hints, as for every built-in action.
   */
  prefill?(args: Record<string, unknown>): { slots: Record<string, unknown>; extra: Record<string, unknown> }
  /** A plugin action that takes a photo with the sentence (`required` also asks for it as a step). */
  photo?: 'optional' | 'required'
  /** Reasons to show on the card before the sender confirms; `blocked` takes the confirm button away. */
  review?(payload: P, user: ChatUser): Promise<{ lines: string[]; blocked: boolean }>
  /** Runs before the first step: initial state, or a reply that ends the flow (for example nothing to approve). */
  start?(user: ChatUser, now: Date): Promise<{ state: FlowState } | { replyVi: string }>
  steps: readonly FlowStep[]
  /** The complete payload the card shows; built from the flow state once every step is answered. */
  payloadSchema: z.ZodType<P, z.ZodTypeDef, unknown>
  /** Text of the second card; required when `risk` is 'high', null otherwise. */
  consequenceVi: string | null
  preview(payload: P, user: ChatUser): Promise<string[]>
  /** The same use case as the route, as the user. Returns the line that replaces the card text. */
  execute(payload: P, user: ChatUser, deps: ChatActionDeps, now: Date, meta?: ExecuteMeta): Promise<string>
}

/** What A7 returns for a sentence (C7). The web validates names and arguments before acting on it. */
export type Intent =
  | { type: 'tool'; name: string; args: Record<string, unknown>; replyVi?: string; reset?: boolean }
  | { type: 'action'; name: string; args: Record<string, unknown>; replyVi?: string; reset?: boolean }
  | { type: 'unknown'; replyVi?: string; reset?: boolean }
