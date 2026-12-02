// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { StrategyPlanRepository } from '@/domain/agent/ports/StrategyPlanRepository'
import { previousSeason, quarterRange, sameQuarterLastYear, type DemandSignalRows, type Figures, type GoalDef } from '@/domain/agent/strategy'

export interface StrategyInputs {
  season: string
  goals: { key: string; label_vi: string; unit_vi: string; direction: 'up' | 'down'; cumulative: boolean }[]
  current: Figures
  last_year: Figures
  previous: Figures
  demand: DemandSignalRows
  /** One per plugin whose figures could not be read; its goals are null. */
  warnings: string[]
  adopted: { id: string; season: string } | null
  draft_exists: boolean
}

export interface StrategyInputsDeps {
  plans: Pick<StrategyPlanRepository, 'adoptedFor' | 'draftExists'>
  goals(htxCode: string): Promise<GoalDef[]>
  figures(htxCode: string, season: string): Promise<{ figures: Figures; warnings: string[] }>
  demand(htxCode: string, from: Date, to: Date): Promise<DemandSignalRows>
}

/** The figures A11 reads before it drafts a season (contract C3). */
export class StrategyInputsUseCase {
  constructor(private readonly deps: StrategyInputsDeps) {}

  async execute(htxCode: string, season: string): Promise<StrategyInputs> {
    // A11 runs on the first day of the season, when its own quarter has no sessions yet: demand is the last complete quarter.
    const { from, to } = quarterRange(previousSeason(season))
    const [goals, current, lastYear, previous, demand, adopted, draftExists] = await Promise.all([
      this.deps.goals(htxCode),
      this.deps.figures(htxCode, season),
      this.deps.figures(htxCode, sameQuarterLastYear(season)),
      this.deps.figures(htxCode, previousSeason(season)),
      this.deps.demand(htxCode, from, to),
      this.deps.plans.adoptedFor(htxCode, season),
      this.deps.plans.draftExists(htxCode, season),
    ])
    return {
      season,
      goals: goals.map((g) => ({ key: g.key, label_vi: g.labelVi, unit_vi: g.unitVi, direction: g.direction, cumulative: g.cumulative })),
      current: current.figures,
      last_year: lastYear.figures,
      previous: previous.figures,
      demand,
      warnings: Array.from(new Set([...current.warnings, ...lastYear.warnings, ...previous.warnings])),
      adopted: adopted ? { id: adopted.id, season: adopted.season } : null,
      draft_exists: draftExists,
    }
  }
}
