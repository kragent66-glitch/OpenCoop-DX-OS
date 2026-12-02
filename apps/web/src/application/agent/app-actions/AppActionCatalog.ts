// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { Origin, Risk } from '@/domain/agent/proposal'
import type { ActionDefinition, ApproverRole, Bound, IntakeHints, PhotoMode, StarterRole } from '../action-catalog'
import type { AppActionCall } from './apps-actor-client'
import { buildPayloadSchema, fillPreview, payloadFields } from './app-action-schema'
import { PolicyCheckUnavailableError } from '@/domain/errors'
import { isEvidenceStale } from '../actions/journal-evidence'

const PHOTO_READ_TIMEOUT_MS = 3_000
const PHOTO_STALE_VI = 'Ảnh đính kèm đã bị xoá, bị cách ly hoặc đã thay đổi.'

export interface AgentActionManifest {
  name: string
  title_vi: string
  risk: Risk
  approver_roles: ApproverRole[]
  money?: boolean
  path: string
  payload: unknown
  preview_vi?: string
  editable?: string[]
  food_safety?: boolean
  guardrails?: { bounds?: Record<string, { min?: number; max?: number; reason_vi: string }>; checks?: string[] }
  origins?: Origin[]
  starters?: StarterRole[]
  intake?: { examples_vi?: string[]; fields?: Record<string, { description_vi: string }> }
  photo?: PhotoMode
}

export interface AgentActionWorker {
  name: string
  path: string
  every_minutes?: number
  on?: string[]
}

/** The agent calls `suggestions` and each worker; either may be absent, so nothing here may assume `suggestions`. */
export interface AgentBlock {
  suggestions?: string
  checks_path?: string
  workers?: AgentActionWorker[]
  actions: AgentActionManifest[]
}

/** An installed app that declares an `agent` block, with the cooperatives it is enabled for (`*` for all). */
export interface AgentAppRecord {
  appId: string
  agent: AgentBlock
  htxCodes: string[]
}

export interface AppActionSource {
  listAgentApps(): Promise<AgentAppRecord[]>
  /** Moves the open proposals of apps that are no longer installed or enabled to `expired`; returns how many. */
  expireOrphaned(): Promise<number>
}

export type AppActionRunner = (call: AppActionCall) => Promise<Record<string, unknown>>

interface Entry {
  definition: ActionDefinition<any>
  htxCodes: ReadonlySet<string>
}

export const APP_KIND_PREFIX = 'app.'

function toGuardrails(appId: string, checksPath: string | null, guardrails: NonNullable<AgentActionManifest['guardrails']>) {
  const bounds: Record<string, Bound> = {}
  for (const [field, { reason_vi, ...limits }] of Object.entries(guardrails.bounds ?? {})) bounds[field] = { ...limits, reasonVi: reason_vi }
  return { appId, checksPath, bounds, checks: guardrails.checks ?? [] }
}

function toIntake(intake: NonNullable<AgentActionManifest['intake']>): IntakeHints {
  const fields: IntakeHints['fields'] = {}
  for (const [field, { description_vi }] of Object.entries(intake.fields ?? {})) fields[field] = { descriptionVi: description_vi }
  return { examplesVi: intake.examples_vi ?? [], fields }
}

function toDefinition(appId: string, checksPath: string | null, action: AgentActionManifest, run: AppActionRunner): ActionDefinition<any> {
  // G2: an accountant approves money only; the load skips (and logs) the action, so nobody can decide it.
  if (action.approver_roles.includes('accountant') && action.money !== true) throw new Error('accountant may approve only money actions')
  const kind = `${APP_KIND_PREFIX}${appId}.${action.name}`
  const table = `app:${appId}`
  return {
    kind,
    titleVi: action.title_vi,
    risk: action.risk,
    approverRoles: action.approver_roles,
    origins: action.origins ?? ['agent'],
    autonomy: action.money === true || action.food_safety === true ? 'never' : 'auto',
    money: action.money === true,
    foodSafety: action.food_safety === true,
    ...(action.starters && { starters: action.starters }),
    ...(action.guardrails && { guardrails: toGuardrails(appId, checksPath, action.guardrails) }),
    ...(action.photo && { photo: action.photo }),
    ...(action.intake && { intake: toIntake(action.intake) }),
    channels: ['web', 'telegram'],
    payloadSchema: buildPayloadSchema(action.payload),
    payloadFields: payloadFields(action.payload),
    editableFields: action.editable ?? [],
    humanOnlyFields: [],
    subjectTable: null,
    repeatAfterHours: 24,
    expiresAfterHours: 72,
    preview(payload) {
      const labels = (payload._labels ?? {}) as Record<string, string>
      return [fillPreview(action.preview_vi ?? action.title_vi, payload, labels)]
    },
    // The dedupe subjects are the ids the app named in the evidence rows it sent with the suggestion.
    subjects(_payload, evidence) {
      return (evidence?.rows ?? []).filter((row) => row.table === table).map((row) => row.id)
    },
    // The app re-checks its own rules when the action runs. The core re-reads the photo it holds as evidence: a photo
    // that is gone (deleted, quarantined) or changed makes the draft stale; a storage failure is not "stale".
    async isStale(_payload, evidence, ctx) {
      const files = (evidence?.rows ?? []).filter((row) => row.table === 'file')
      if (files.length === 0) return false
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        // The same 3 s as a plugin check: a stalled storage read is "could not check", not a hung decision.
        const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('photo read timed out')), PHOTO_READ_TIMEOUT_MS) })
        return (await Promise.race([isEvidenceStale({ ...evidence, rows: files }, ctx.htxCode, ctx.loaders), timeout])) ? PHOTO_STALE_VI : false
      } catch {
        throw new PolicyCheckUnavailableError('Chưa kiểm tra được ảnh đính kèm. Vui lòng thử lại sau.')
      } finally {
        clearTimeout(timer)
      }
    },
    async execute(payload, approver, ctx) {
      const { _labels, ...body } = payload as Record<string, unknown>
      return { result: await run({ appId, path: action.path, body, approver, ...(ctx?.requestedBy && { requestedBy: ctx.requestedBy }) }) }
    },
  }
}

/** The catalogue entries of installed mini-apps (C3), kept for `ttlMs` and read synchronously by `getAction`. */
export class AppActionCatalog {
  private entries = new Map<string, Entry>()
  private loadedAt: number | null = null
  private loading: Promise<void> | null = null

  constructor(
    private readonly source: AppActionSource,
    private readonly run: AppActionRunner,
    private readonly ttlMs = 60_000,
    private readonly now: () => number = () => Date.now()
  ) {}

  /** Cleared on install or remove; the next `ensure` reloads. */
  invalidate(): void {
    this.loadedAt = null
  }

  /** Loads when the entries are older than `maxAgeMs` (the TTL by default). A failed load keeps the old entries and is retried on the next call. */
  async ensure(maxAgeMs = this.ttlMs): Promise<void> {
    if (this.loadedAt !== null && this.now() - this.loadedAt < maxAgeMs) return
    this.loading ??= this.load().finally(() => {
      this.loading = null
    })
    return this.loading
  }

  private async load(): Promise<void> {
    try {
      // Expire first so a proposal of a removed app never outlives the load that notices the removal.
      await this.source.expireOrphaned().catch((err) => console.error('[AppActionCatalog] could not expire orphaned proposals', err))
      const next = new Map<string, Entry>()
      for (const app of await this.source.listAgentApps()) {
        for (const action of app.agent.actions ?? []) {
          try {
            const definition = toDefinition(app.appId, app.agent.checks_path ?? null, action, this.run)
            next.set(definition.kind, { definition, htxCodes: new Set(app.htxCodes) })
          } catch (err) {
            console.error(`[AppActionCatalog] skipped ${app.appId} action ${action?.name}:`, err instanceof Error ? err.message : err)
          }
        }
      }
      this.entries = next
      this.loadedAt = this.now()
    } catch (err) {
      console.error('[AppActionCatalog] could not load the app actions; keeping the previous ones', err)
    }
  }

  /** Every definition of the apps enabled for the cooperative (`*` apps included). */
  listFor(htxCode: string): ActionDefinition<any>[] {
    return Array.from(this.entries.values()).filter((e) => e.htxCodes.has('*') || e.htxCodes.has(htxCode)).map((e) => e.definition)
  }

  /** With a cooperative, only an app enabled for it resolves; without one (display only), any installed app does. */
  find(kind: string, htxCode?: string): ActionDefinition<any> | undefined {
    if (!kind.startsWith(APP_KIND_PREFIX)) return undefined
    const entry = this.entries.get(kind)
    if (!entry) return undefined
    if (htxCode !== undefined && !entry.htxCodes.has('*') && !entry.htxCodes.has(htxCode)) return undefined
    return entry.definition
  }
}
