// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { AppsActorClient, type AppReadCall } from '@/application/agent/app-actions/apps-actor-client'
import { seasonFigures as coreSeasonFigures } from '@/application/agent/strategy/season-figures'
import { hasPack } from '@/domain/packs/packs'
import { CORE_GOAL_DEFS, TEA_GOAL_DEFS, type Figures, type GoalDef } from '@/domain/agent/strategy'
import { prisma } from '@/infrastructure/db/prisma.client'
import { PrismaInstalledAppRepository } from '@/infrastructure/db/repositories/prisma-installed-app-repository'

const KEY_RE = /^[a-z][a-z0-9_]{1,39}$/

/** An installed plugin enabled for the cooperative that declares `strategy:` (contract C7). */
export interface StrategyApp {
  appId: string
  /** The path of the `reads.provide` entry named by `strategy.figures_read`. */
  figuresPath: string
  goals: GoalDef[]
}

export interface GoalSourceDeps {
  hasTeaPack(htxCode: string): Promise<boolean>
  strategyApps(htxCode: string): Promise<StrategyApp[]>
  readApp(call: AppReadCall): Promise<{ status: number; body: unknown }>
  /** `tea` false skips the tea-pack queries. */
  coreFigures(htxCode: string, season: string, tea: boolean): Promise<Figures>
}

/** What a request resolves once about a cooperative: the tea pack and the strategy plugins. */
export interface GoalContext {
  tea: boolean
  apps: StrategyApp[]
}

const READ_DEADLINE_MS = 5_000

const installedApps = new PrismaInstalledAppRepository()
const actor = new AppsActorClient()

/** The `strategy:` of a manifest, or null when it has none or it is malformed (it was validated at install; never trust it twice). */
export function parseStrategy(appId: string, manifest: Record<string, unknown>): StrategyApp | null {
  const strategy = manifest.strategy as { figures_read?: unknown; goals?: unknown } | undefined
  if (!strategy || typeof strategy.figures_read !== 'string' || !Array.isArray(strategy.goals)) return null
  const provide = (manifest.reads as { provide?: unknown } | undefined)?.provide
  const entry = Array.isArray(provide) ? (provide as { name?: unknown; path?: unknown }[]).find((p) => p.name === strategy.figures_read) : undefined
  if (typeof entry?.path !== 'string') return null
  const goals: GoalDef[] = []
  for (const g of strategy.goals.slice(0, 4) as Record<string, unknown>[]) {
    if (typeof g?.key !== 'string' || !KEY_RE.test(g.key) || typeof g.label_vi !== 'string' || typeof g.unit_vi !== 'string') continue
    if (g.direction !== 'up' && g.direction !== 'down') continue
    goals.push({ key: `${appId}.${g.key}`, labelVi: g.label_vi, unitVi: g.unit_vi, direction: g.direction, cumulative: g.cumulative === true })
  }
  return goals.length ? { appId, figuresPath: entry.path, goals } : null
}

export const defaultGoalSourceDeps: GoalSourceDeps = {
  hasTeaPack: async (htxCode) => {
    const rows = await prisma.$queryRaw<{ enabled_packs: string[] }[]>`SELECT enabled_packs FROM htx_profiles WHERE htx_code = ${htxCode}`
    return hasPack(rows[0]?.enabled_packs ?? [], 'tea-core')
  },
  strategyApps: async (htxCode) => {
    // `list` is the enabled-for-this-cooperative rule (pack included) that menus and the read relay use.
    const apps = await installedApps.list(htxCode)
    const found = await Promise.all(
      apps.map(async (app) => {
        const manifest = await installedApps.findManifest(app.id)
        return manifest ? parseStrategy(app.id, manifest) : null
      })
    )
    return found.filter((app): app is StrategyApp => app !== null)
  },
  readApp: (call) => actor.read(call),
  coreFigures: (htxCode, season, tea) => coreSeasonFigures(htxCode, season, undefined, tea),
}

/** The goals the cooperative can plan on: core, the tea pack if enabled, then each enabled plugin that declares `strategy:`. */
export async function goalDefs(htxCode: string, deps: GoalSourceDeps = defaultGoalSourceDeps, context?: GoalContext): Promise<GoalDef[]> {
  const { tea, apps } = context ?? (await goalContext(htxCode, deps))
  return [...CORE_GOAL_DEFS, ...(tea ? TEA_GOAL_DEFS : []), ...apps.flatMap((app) => app.goals)]
}

/** Resolve once per request and pass to `goalDefs` and every `seasonFigures`, so three quarters do not ask three times. */
export async function goalContext(htxCode: string, deps: GoalSourceDeps = defaultGoalSourceDeps): Promise<GoalContext> {
  const [tea, apps] = await Promise.all([deps.hasTeaPack(htxCode), deps.strategyApps(htxCode)])
  return { tea, apps }
}

const warningOf = (appId: string) => `${appId}: không đọc được số liệu`

async function pluginFigures(deps: GoalSourceDeps, htxCode: string, season: string, app: StrategyApp): Promise<{ figures: Figures; warning: string | null }> {
  const figures: Figures = Object.fromEntries(app.goals.map((g) => [g.key, null]))
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    // One deadline for the whole read, the token fetch included.
    const pending = deps.readApp({ appId: app.appId, path: app.figuresPath, query: `season=${season}`, htxCode })
    pending.catch(() => undefined)
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('The plugin read ran past its deadline')), READ_DEADLINE_MS)
    })
    const { status, body } = await Promise.race([pending, deadline])
    const raw = (body as { figures?: unknown } | null)?.figures
    // Any non-200, and any body that is not `{figures: {...}}`, is a failed read: the provider's own 401 or 403 is not told apart.
    if (status !== 200 || typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { figures, warning: warningOf(app.appId) }
    const read: Figures = {}
    for (const goal of app.goals) {
      const own = goal.key.slice(app.appId.length + 1)
      const value = Object.hasOwn(raw, own) ? ((raw as Record<string, unknown>)[own] ?? null) : null
      // A declared key that is neither a finite number nor null spoils the whole read; keys it did not declare are never looked at.
      if (value !== null && !(typeof value === 'number' && Number.isFinite(value))) return { figures, warning: warningOf(app.appId) }
      read[goal.key] = value
    }
    return { figures: read, warning: null }
  } catch {
    return { figures, warning: warningOf(app.appId) }
  } finally {
    clearTimeout(timer)
  }
}

/** The figures of a quarter for the goals of `goalDefs`, and one warning per plugin that could not be read. A goal with no figure is null. */
export async function seasonFigures(
  htxCode: string,
  season: string,
  deps: GoalSourceDeps = defaultGoalSourceDeps,
  context?: GoalContext
): Promise<{ figures: Figures; warnings: string[] }> {
  const { tea, apps } = context ?? (await goalContext(htxCode, deps))
  const core = await deps.coreFigures(htxCode, season, tea)
  const keys = [...CORE_GOAL_DEFS, ...(tea ? TEA_GOAL_DEFS : [])].map((g) => g.key)
  const figures: Figures = Object.fromEntries(keys.map((key) => [key, core[key] ?? null]))
  const warnings: string[] = []
  for (const result of await Promise.all(apps.map((app) => pluginFigures(deps, htxCode, season, app)))) {
    Object.assign(figures, result.figures)
    if (result.warning) warnings.push(result.warning)
  }
  return { figures, warnings }
}
