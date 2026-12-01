// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { z } from 'zod'
import { evidenceDigest } from '@/domain/agent/evidence'
import { PHOTO_UNREADABLE_VI, intakeFileEvidence } from '@/application/agent/actions/journal-evidence'
import { intakePhotoKey } from '@/infrastructure/storage/intake-photo-key'
import { PolicyBlockedError, PolicyCheckUnavailableError, ValidationError } from '@/domain/errors'
import type { ActionDefinition } from '@/application/agent/action-catalog'
import { evaluateProposalPolicy } from '@/application/agent/policy'
import type { CreateUserDraftUseCase } from '@/application/agent/intake/CreateUserDraftUseCase'
import { buildSchemaSteps, validateExtractedArgs, type SchemaStep } from '@/application/agent/intake/schema-flow'
import type { AppActionKind, ChatAction, ChatRole, FlowStep } from './types'

export const DRAFT_SENT_VI = 'Đã gửi để duyệt'
export const DRAFT_DEDUPED_VI = 'Tin nhắn này đã được gửi để duyệt trước đó.'
const CHAT_ROLES: readonly string[] = ['farmer', 'officer', 'manager']
const DEFAULT_TEXT_MAX = 500
// A number with no limit has an open range; the engine then asks for "một số" without printing one.
const NO_MIN = Number.NEGATIVE_INFINITY
const NO_MAX = Number.POSITIVE_INFINITY
const GONE_VI = 'Việc này không còn dùng được, bạn thử lại sau nhé.'
const REVIEW_LINES_MAX = 3
const REVIEW_LINE_MAX = 120

export interface PluginChatActionDeps {
  drafts: Pick<CreateUserDraftUseCase, 'execute'>
}

const PHOTO_PROMPT_VI = 'Gửi một ảnh minh chứng.'

/** A storage failure while reading the photo is "try again" with its own text, not the generic failure. */
async function readPhoto(photos: { get(key: string): Promise<Buffer> }, key: string): Promise<Buffer> {
  try {
    return await photos.get(key)
  } catch {
    throw new PolicyCheckUnavailableError(PHOTO_UNREADABLE_VI)
  }
}

const stringOf = (value: unknown): string => String(value)

function flowStep(step: SchemaStep, definition: ActionDefinition): FlowStep {
  if (step.kind === 'photo') {
    return {
      slot: step.field,
      promptVi: PHOTO_PROMPT_VI,
      kind: 'photo',
      optional: false,
      photoKey: (user, mimeType = 'image/jpeg') => intakePhotoKey(user.tenant.htxCode, mimeType),
    }
  }
  const promptVi = definition.intake?.fields[step.field]?.descriptionVi ?? `Nhập ${step.field}:`
  const base = { slot: step.field, promptVi }
  switch (step.kind) {
    case 'choice':
      return { ...base, kind: 'choice', choices: async () => (step.choices ?? []).map((v) => ({ value: stringOf(v), label: stringOf(v) })) }
    case 'boolean':
      return {
        ...base,
        kind: 'choice',
        choices: async () => [
          { value: 'true', label: 'Có' },
          { value: 'false', label: 'Không' },
        ],
      }
    case 'integer':
    case 'number':
      return { ...base, kind: step.kind, min: step.min ?? NO_MIN, max: step.max ?? NO_MAX, ...(step.boundsReasonVi && { boundsReasonVi: step.boundsReasonVi }), ...(step.bound && { bound: step.bound }) }
    case 'text':
      return { ...base, kind: 'text', maxLength: step.maxLength ?? DEFAULT_TEXT_MAX, ...(step.minLength !== undefined && { minLength: step.minLength }) }
  }
}

/** Chat state keeps a choice as its text; this puts booleans and numeric enums back before the payload schema judges them. */
function restoreTypes(definition: ActionDefinition, raw: Record<string, unknown>): Record<string, unknown> {
  const out = { ...raw }
  for (const [name, field] of Object.entries(definition.payloadFields ?? {})) {
    const value = out[name]
    if (typeof value !== 'string') continue
    if (field.type === 'boolean') out[name] = value === 'true' ? true : value === 'false' ? false : value
    else if (field.enum && field.type !== 'string') out[name] = field.enum.find((option) => stringOf(option) === value) ?? value
  }
  return out
}

/** Makes the flow state and the extracted values the same shape: booleans and numeric enum values become their choice text. */
function toChoiceText(definition: ActionDefinition, payload: Record<string, unknown>): Record<string, unknown> {
  const out = { ...payload }
  for (const [name, field] of Object.entries(definition.payloadFields ?? {})) {
    if (name in out && (field.type === 'boolean' || (field.enum && field.type !== 'string'))) out[name] = stringOf(out[name])
  }
  return out
}

/**
 * The chat flow of a plugin action that accepts user drafts, built from its payload schema (spec §4.5). It is reached by a
 * sentence only: no menu button names it. Confirming sends a user draft for approval and nothing else.
 */
export function pluginChatAction(definition: ActionDefinition, deps: PluginChatActionDeps): ChatAction {
  const steps = buildSchemaSteps(definition)
  const asked = steps.filter((step) => step.required)
  const askedFields = new Set(asked.map((step) => step.field))
  const schema = z.record(z.unknown()).transform((raw) => restoreTypes(definition, raw)).pipe(definition.payloadSchema)

  return {
    name: definition.kind as AppActionKind,
    titleVi: definition.titleVi,
    risk: definition.risk,
    roles: (definition.starters ?? []).filter((role): role is ChatRole => CHAT_ROLES.includes(role)),
    routes: [],
    args: [],
    steps: asked.map((step) => flowStep(step, definition)),
    ...(definition.photo && definition.photo !== 'none' && { photo: definition.photo }),
    payloadSchema: schema as unknown as ChatAction['payloadSchema'],
    consequenceVi: definition.risk === 'high' ? 'Việc này sẽ được gửi cho người duyệt trước khi ghi.' : null,
    prefill(args) {
      const { payload } = validateExtractedArgs(definition, args)
      const text = toChoiceText(definition, payload)
      const slots: Record<string, unknown> = {}
      const extra: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(text)) (askedFields.has(key) ? slots : extra)[key] = value
      return { slots, extra }
    },
    async preview(payload) {
      return definition.preview(payload)
    },
    // The same rules the server applies on submit, without the plugin checks (they run when the draft is sent).
    async review(payload, user) {
      const result = await evaluateProposalPolicy(
        { stage: 'create', definition, payload, origin: 'user', risk: definition.risk, requesterRole: user.tenant.role, requestedBy: user.tenant.userId, deciderId: null, actor: user.tenant },
        { check: async () => { throw new Error('not run on the card') } }
      )
      const shown = result.verdicts.filter((v) => v.outcome !== 'allow').sort((a, b) => Number(b.outcome === 'block') - Number(a.outcome === 'block'))
      return { lines: shown.slice(0, REVIEW_LINES_MAX).map((v) => v.reason_vi.slice(0, REVIEW_LINE_MAX)), blocked: shown.some((v) => v.outcome === 'block') }
    },
    async execute(payload, user, chat, now, meta) {
      const photoKey = meta?.photoKey
      try {
        const rows = photoKey ? [intakeFileEvidence(photoKey, await readPhoto(chat.photos, photoKey))] : []
        const result = await deps.drafts.execute({
          tenant: user.tenant,
          userName: user.userName,
          kind: definition.kind,
          payload,
          sourceRef: meta?.sourceRef ?? `telegram:${user.chatId}:${now.getTime()}`,
          replyChannel: 'telegram',
          evidence: { rows, sha256: evidenceDigest(rows) },
        })
        if ('deduped' in result && meta) meta.skipAudit = true
        // The first draft of this message keeps its own photo; this copy has no draft to hold one.
        if ('deduped' in result && photoKey) await chat.photos.delete(photoKey).catch(() => undefined)
        return 'deduped' in result ? DRAFT_DEDUPED_VI : DRAFT_SENT_VI
      } catch (err) {
        // The chat shows every reason of the block, not only the first one the error message carries.
        if (err instanceof PolicyBlockedError) throw new ValidationError(err.reasons.map((r) => r.reason_vi).join(' '))
        // A bare code (UNKNOWN_KIND, INVALID_PAYLOAD) is for logs, not for a farmer.
        if (err instanceof ValidationError && /^[A-Z_]+$/.test(err.message)) throw new ValidationError(GONE_VI)
        throw err
      }
    },
  }
}
