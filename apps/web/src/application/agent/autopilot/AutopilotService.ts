// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ACTION_CATALOG, type ActionDefinition } from '@/application/agent/action-catalog'
import type { AppActionCatalog } from '@/application/agent/app-actions/AppActionCatalog'
import { vnDayOf, vnDayStart } from '@/application/agent/campaign/vn-day'
import type { KindMatchRate, StopReason } from '@/domain/agent/autopilot'
import { MATCH_WINDOW_MS, MAX_DAILY_CAP, MIN_PROBATION_MATCH_RATE, REAUTH_MAX_AGE_SECONDS, probationPassed } from '@/domain/agent/autopilot'
import type { AutopilotDayItemRecord, AutopilotRepository } from '@/domain/agent/ports/AutopilotRepository'
import { ValidationError } from '@/domain/errors'
import { windowFor } from './eligibility'

/** The match rate below which the enable screen warns (spec §11.3); the same line is now the probation block. */
export const MATCH_RATE_WARNING = MIN_PROBATION_MATCH_RATE

/** The session's sign-in is older than five minutes (or unknown): the web sends the person through sign-in again. */
export class ReauthRequiredError extends Error {
  constructor() {
    super('REAUTH_REQUIRED')
    this.name = 'ReauthRequiredError'
  }
}

export interface AutopilotKindView {
  kind: string
  title_vi: string
  autonomy: ActionDefinition['autonomy']
  risk: ActionDefinition['risk']
  window_minutes: number
  /** Share of a person's decisions in the last 30 days that matched; null with no sample. */
  match_rate: number | null
  sample: number
  warning: boolean
  /** At least 10 decisions and a match rate of at least 90%: the kind may run on its own. */
  probation_passed: boolean
}

export interface AutopilotRunItem {
  proposal_id: string
  kind: string
  title_vi: string
  preview: string
  ran_at: string
  status: 'executed' | 'failed'
}

export interface AutopilotView {
  enabled: boolean
  enabled_by_name: string | null
  enabled_at: string | null
  stopped_at: string | null
  stop_reason: StopReason | null
  daily_cap: number
  unlocked_kinds: string[]
  kinds: AutopilotKindView[]
  today: { ran: number; blocked: number; pending: number; items: AutopilotRunItem[] }
}

export interface AutopilotNotifier {
  /** Tells every linked manager and officer; a failure never fails the change itself. */
  enabled(htxCode: string, enabledByName: string, unlockedKinds: string[], dailyCap: number): Promise<void>
  stopped(htxCode: string, reason: StopReason, returned: number, dailyCap: number): Promise<void>
}

export interface EnableInput {
  htxCode: string
  userId: string
  userName: string
  unlockedKinds: string[]
  dailyCap: number
  acknowledged: boolean
  /** Seconds since the epoch of the session's last sign-in with credentials. */
  authTime: number | undefined
  now?: Date
}

/** The kinds the mode may run on its own (spec §4.3): low risk, `auto`, neither money nor food safety. */
function isAutoKind(definition: ActionDefinition): boolean {
  return (
    definition.risk === 'low' &&
    definition.autonomy === 'auto' &&
    !definition.money &&
    !definition.foodSafety &&
    definition.approverRoles.includes('manager') // the tick runs it as the manager who enabled the mode
  )
}

function kindViews(definitions: ActionDefinition[], rates: KindMatchRate[]): AutopilotKindView[] {
  return definitions.map((definition) => {
    const rate = rates.find((r) => r.kind === definition.kind)
    const share = rate && rate.sample > 0 ? rate.matched / rate.sample : null
    return {
      kind: definition.kind,
      title_vi: definition.titleVi,
      autonomy: definition.autonomy,
      risk: definition.risk,
      window_minutes: windowFor(definition) / 60_000,
      match_rate: share,
      sample: rate?.sample ?? 0,
      warning: share !== null && share < MATCH_RATE_WARNING,
      probation_passed: probationPassed(rate),
    }
  })
}

/** One auto-run as a line of the screen and of the 18:00 report; an unreadable payload keeps the title as its line. */
export function describeRunItem(
  row: AutopilotDayItemRecord,
  findApp: (kind: string) => ActionDefinition | undefined
): AutopilotRunItem {
  const definition = Object.prototype.hasOwnProperty.call(ACTION_CATALOG, row.kind) ? ACTION_CATALOG[row.kind] : findApp(row.kind)
  let preview = definition?.titleVi ?? row.kind
  try {
    const lines = definition?.preview(row.payload) ?? []
    if (lines.length > 0) preview = lines.join(' ').slice(0, 200)
  } catch {
    // A payload the preview cannot read keeps the title as its line.
  }
  return { proposal_id: row.id, kind: row.kind, title_vi: definition?.titleVi ?? row.kind, preview, ran_at: row.decidedAt.toISOString(), status: row.status }
}

/** The enable screen, the status, and the turn on and off of autonomous mode on the web (contract C4). */
export class AutopilotService {
  constructor(
    private readonly deps: { autopilot: AutopilotRepository; notifier: AutopilotNotifier; apps?: Pick<AppActionCatalog, 'ensure' | 'find' | 'listFor'>; now?: () => Date }
  ) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date()
  }

  /** The built-in kinds and the actions of the cooperative's apps that may run on their own. */
  private async autoDefinitions(htxCode: string): Promise<ActionDefinition[]> {
    await this.deps.apps?.ensure()
    const apps = this.deps.apps?.listFor(htxCode) ?? []
    return [...Object.values(ACTION_CATALOG), ...apps].filter(isAutoKind)
  }

  private async runItems(htxCode: string, dayStart: Date): Promise<AutopilotRunItem[]> {
    const rows = await this.deps.autopilot.dayItems(htxCode, dayStart)
    return rows.map((row) => describeRunItem(row, (kind) => this.deps.apps?.find(kind, htxCode)))
  }

  async view(htxCode: string): Promise<AutopilotView> {
    const now = this.now()
    const config = await this.deps.autopilot.get(htxCode)
    const rates = await this.deps.autopilot.matchRates(htxCode, new Date(now.getTime() - MATCH_WINDOW_MS))
    const dayStart = vnDayStart(vnDayOf(now))
    const counts = await this.deps.autopilot.dayCounts(htxCode, dayStart, now)
    const definitions = await this.autoDefinitions(htxCode)
    const eligibleKinds = new Set(definitions.map((d) => d.kind))
    return {
      enabled: config.enabled,
      enabled_by_name: config.enabledByName,
      enabled_at: config.enabledAt?.toISOString() ?? null,
      stopped_at: config.stoppedAt?.toISOString() ?? null,
      stop_reason: config.stopReason,
      daily_cap: config.dailyCap,
      // The column keeps its old data; only kinds that are still eligible are shown.
      unlocked_kinds: config.unlockedKinds.filter((kind) => eligibleKinds.has(kind)),
      kinds: kindViews(definitions, rates),
      today: {
        ran: counts.autoRuns,
        blocked: counts.blocked,
        pending: await this.deps.autopilot.countPending(htxCode),
        items: await this.runItems(htxCode, dayStart),
      },
    }
  }

  /** Only a manager with a sign-in at most five minutes old, who acknowledged the screen, turns the mode on. */
  async enable(input: EnableInput): Promise<AutopilotView> {
    const now = input.now ?? this.now()
    if (!input.acknowledged) throw new ValidationError('Bạn cần xác nhận đã hiểu trước khi bật tự vận hành')
    if (!Number.isInteger(input.dailyCap) || input.dailyCap < 1 || input.dailyCap > MAX_DAILY_CAP) {
      throw new ValidationError(`Giới hạn mỗi ngày phải từ 1 đến ${MAX_DAILY_CAP}`)
    }
    if (input.authTime === undefined || now.getTime() / 1000 - input.authTime > REAUTH_MAX_AGE_SECONDS) {
      throw new ReauthRequiredError()
    }

    // `unlockedKinds` is ignored: nothing opens any more (spec §4.3). The probation is a hard block at run time.
    const rates = await this.deps.autopilot.matchRates(input.htxCode, new Date(now.getTime() - MATCH_WINDOW_MS))
    // The screen as the manager saw it: the kinds, their rates and the caps. It is saved whole in the audit event.
    const snapshot = {
      kinds: kindViews(await this.autoDefinitions(input.htxCode), rates),
      daily_cap: input.dailyCap,
      household_message_cap: 2,
      acknowledged: true,
    }
    await this.deps.autopilot.enable(input.htxCode, {
      userId: input.userId,
      userName: input.userName,
      // Ignored from the request; the column keeps what it held (it is filtered when read).
      unlockedKinds: (await this.deps.autopilot.get(input.htxCode)).unlockedKinds,
      dailyCap: input.dailyCap,
      snapshot,
    })
    await this.deps.notifier
      .enabled(input.htxCode, input.userName, [], input.dailyCap)
      .catch((err) => console.error('[Autopilot] could not queue the enable message', err))
    return this.view(input.htxCode)
  }

  /** Dừng ngay: stops with reason `manual`. Already off answers `null`. */
  async stop(htxCode: string, userId: string): Promise<{ returned: number } | null> {
    const config = await this.deps.autopilot.get(htxCode)
    const stopped = await this.deps.autopilot.stop(htxCode, 'manual', userId)
    if (stopped) {
      await this.deps.notifier
        .stopped(htxCode, 'manual', stopped.returned, config.dailyCap)
        .catch((err) => console.error('[Autopilot] could not queue the stop message', err))
    }
    return stopped
  }
}
