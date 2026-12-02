// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { StrategyInputsUseCase } from '@/application/agent/strategy/StrategyInputsUseCase'
import { goalContext, goalDefs, seasonFigures } from '@/application/agent/strategy/goal-sources'
import { SEASON_PATTERN } from '@/domain/agent/strategy'
import { ValidationError } from '@/domain/errors'
import { PrismaStrategyPlanRepository } from '@/infrastructure/db/agent/PrismaStrategyPlanRepository'
import { demandSignals } from '@/infrastructure/db/workflow-core/demand-signals'
import { requireAgentCaller } from '@/lib/api/internal-agent-auth'
import { withErrorHandler } from '@/lib/api/withErrorHandler'
import { labsOnly } from '@/lib/labs'

/** The figures A11 reads before it drafts a season (contract C6). */
async function getInternalStrategyInputs(request: Request) {
  const caller = await requireAgentCaller(request)
  const season = new URL(request.url).searchParams.get('season') ?? ''
  if (!SEASON_PATTERN.test(season)) throw new ValidationError('INVALID_SEASON')
  // The tea pack and the plugin list are asked once, not once per quarter.
  const context = await goalContext(caller.htxCode)
  const inputs = await new StrategyInputsUseCase({
    plans: new PrismaStrategyPlanRepository(),
    goals: (htxCode) => goalDefs(htxCode, undefined, context),
    figures: (htxCode, forSeason) => seasonFigures(htxCode, forSeason, undefined, context),
    demand: demandSignals,
  }).execute(caller.htxCode, season)
  return NextResponse.json({ data: inputs })
}

export const GET = withErrorHandler(labsOnly(getInternalStrategyInputs))

// DXOS_LABS is read per request; a prerendered answer would freeze the switch into the build.
export const dynamic = 'force-dynamic'
