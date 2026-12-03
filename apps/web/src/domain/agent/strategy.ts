// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

/** `journal_on_time_rate`, or a plugin's `<app_id>.<key>`. */
export const GOAL_KEY_PATTERN = /^[a-z_]{2,40}$|^[a-z0-9-]{2,40}\.[a-z0-9_]{2,40}$/
export type GoalKey = string
export type GoalDirection = 'up' | 'down'

/** What a goal is called and which way is better; the figures themselves come from the goal sources. */
export interface GoalDef {
  key: GoalKey
  labelVi: string
  unitVi: string
  direction: GoalDirection
  /** True when the figure adds up over the quarter, so a target is pro-rated; a rate is compared as it stands. */
  cumulative: boolean
}

/** The one goal every cooperative has; null when it has no journals. */
export const CORE_GOAL_DEFS: readonly GoalDef[] = [
  { key: 'journal_on_time_rate', labelVi: 'Nhật ký đúng hạn', unitVi: '%', direction: 'up', cumulative: false },
]

/** The built-in `tea-core` pack's goals: keys and definitions unchanged, so approved plans and A9/A10 keep working. */
export const TEA_GOAL_DEFS: readonly GoalDef[] = [
  { key: 'yield_kg', labelVi: 'Sản lượng', unitVi: 'kg', direction: 'up', cumulative: true },
  { key: 'diseased_parcel_rate', labelVi: 'Thửa có bệnh', unitVi: '%', direction: 'down', cumulative: false },
  { key: 'shop_revenue_vnd', labelVi: 'Doanh thu cửa hàng', unitVi: 'đồng', direction: 'up', cumulative: true },
]

/** The campaign goal an item serves when the plan raises this goal (contract C6); the shop and plugins have none. */
export const CAMPAIGN_GOAL_OF_SEASON_GOAL: Readonly<Record<string, string | undefined>> = {
  yield_kg: 'harvest',
  diseased_parcel_rate: 'inspection',
  journal_on_time_rate: 'journal_backlog',
}

export type Figures = Record<GoalKey, number | null>

/** A quarter of customer demand from the sales and cs chats (contract C6); no phone number, id number or email in it. */
export interface DemandSignalRows {
  sessions: number
  complaints: number
  top_products: { name: string; count: number }[]
  top_intents: { intent: string; count: number }[]
  requests_vi: string[]
}

export const INITIATIVE_KINDS = ['miniapp', 'training', 'partner', 'expand', 'outside'] as const
export type InitiativeKind = (typeof INITIATIVE_KINDS)[number]

export interface PlanGoal {
  key: GoalKey
  label_vi: string
  unit_vi: string
  baseline: number
  target: number
  direction: GoalDirection
  /** Absent on plans stored before plugin goals; then the tea definition decides. */
  cumulative?: boolean
}

export interface PlanInitiative {
  kind: InitiativeKind
  title_vi: string
}

export type PlanStatus = 'draft' | 'adopted' | 'superseded'

export interface StrategyPlan {
  id: string
  htxCode: string
  season: string
  goals: PlanGoal[]
  priorities: string[]
  initiatives: PlanInitiative[]
  warnings: string[]
  status: PlanStatus
  proposalId: string | null
  adoptedBy: string | null
  adoptedAt: Date | null
  runId: string | null
  createdAt: Date
}

export const SEASON_PATTERN = /^[0-9]{4}-Q[1-4]$/
const VN_OFFSET = '+07:00'

/** The quarter (`YYYY-Qn`) of a Vietnam calendar day (`YYYY-MM-DD`). */
export function seasonOfDay(day: string): string {
  return `${day.slice(0, 4)}-Q${Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1}`
}

export function previousSeason(season: string): string {
  const year = Number(season.slice(0, 4))
  const quarter = Number(season.slice(6))
  return quarter === 1 ? `${year - 1}-Q4` : `${year}-Q${quarter - 1}`
}

export function sameQuarterLastYear(season: string): string {
  return `${Number(season.slice(0, 4)) - 1}${season.slice(4)}`
}

/** The quarter as instants: from Vietnam midnight of its first day, up to (not including) the next quarter's. */
export function quarterRange(season: string): { from: Date; to: Date } {
  const year = Number(season.slice(0, 4))
  const quarter = Number(season.slice(6))
  const month = (n: number) => String(n).padStart(2, '0')
  const from = new Date(`${year}-${month((quarter - 1) * 3 + 1)}-01T00:00:00${VN_OFFSET}`)
  const to =
    quarter === 4
      ? new Date(`${year + 1}-01-01T00:00:00${VN_OFFSET}`)
      : new Date(`${year}-${month(quarter * 3 + 1)}-01T00:00:00${VN_OFFSET}`)
  return { from, to }
}

/** True when `target` is worse than `baseline` in the goal's direction. */
export function isBelowLastYear(goal: Pick<PlanGoal, 'baseline' | 'target' | 'direction'>): boolean {
  return goal.direction === 'up' ? goal.target < goal.baseline : goal.target > goal.baseline
}

/** One warning per goal whose target is worse than last year's same quarter (test 37 reads these). */
export function goalWarnings(goals: readonly PlanGoal[]): string[] {
  return goals.filter(isBelowLastYear).map((goal) => `Mục tiêu ${goal.label_vi} thấp hơn cùng kỳ năm trước`)
}

/**
 * A figure and its goal unit as one string: `60%` for a rate, `60 kg` for everything else. Mirrors A10's
 * `_spaced` (platform/agent/dxos_agent/agents/improvement.py), so a goal reads the same in the web and in the
 * agent's rationale.
 */
export function formatWithUnit(value: string | number, unitVi: string): string {
  const unit = unitVi.trim()
  if (!unit) return String(value)
  return unit === '%' ? `${value}%` : `${value} ${unit}`
}
