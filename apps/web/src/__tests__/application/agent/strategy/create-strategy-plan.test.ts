/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { strategyPlanValues } from '@/application/agent/actions/strategy-evidence'
import { CreateStrategyPlanUseCase, createStrategyPlanSchema } from '@/application/agent/strategy/CreateStrategyPlanUseCase'
import { StrategyInputsUseCase } from '@/application/agent/strategy/StrategyInputsUseCase'
import { UnprocessableError, ValidationError } from '@/domain/errors'
import { CORE_GOAL_DEFS, TEA_GOAL_DEFS, type Figures, type GoalDef, type StrategyPlan } from '@/domain/agent/strategy'

const PLAN_ID = '00000000-0000-4000-8000-0000000000b1'
const lastYear: Figures = { yield_kg: 1000, journal_on_time_rate: 80, diseased_parcel_rate: 10, shop_revenue_vnd: null, 'shrimp-farm.harvest_kg': 500 }
const SHRIMP: GoalDef = { key: 'shrimp-farm.harvest_kg', labelVi: 'Sản lượng tôm', unitVi: 'kg', direction: 'up', cumulative: true }
const noWarnings = { warnings: [] as string[] }

function body(overrides: Record<string, unknown> = {}) {
  return {
    season: '2026-Q4',
    goals: [{ key: 'yield_kg', target: 1050 }],
    priorities: ['Tăng Sản lượng'],
    initiatives: [{ kind: 'training', title_vi: 'Tập huấn thu hái' }],
    run_id: null,
    ...overrides,
  }
}

function build(opts: { insert?: { id: string } | null; runOwned?: boolean } = {}) {
  let stored: StrategyPlan | null = null
  const plans = {
    insertDraftIfNone: jest.fn(async (input) => {
      if (opts.insert === null) return null
      stored = {
        id: PLAN_ID, htxCode: input.htxCode, season: input.season, goals: input.goals, priorities: input.priorities,
        initiatives: input.initiatives, warnings: input.warnings, status: 'draft', proposalId: null, adoptedBy: null,
        adoptedAt: null, runId: input.runId, createdAt: new Date(),
      }
      return { id: PLAN_ID }
    }),
    remove: jest.fn(async () => undefined),
    linkProposal: jest.fn(async () => undefined),
    findById: jest.fn(async () => stored),
  }
  const proposals = { create: jest.fn(async () => ({ id: 'prop-1' })), createdSince: jest.fn(async () => false) }
  const loaders = { strategy_plans: jest.fn(async () => (stored ? strategyPlanValues(stored) : null)) }
  const figures = jest.fn(async () => lastYear)
  const runOwned = jest.fn(async () => opts.runOwned ?? true)
  const goals = jest.fn(async () => [...CORE_GOAL_DEFS, ...TEA_GOAL_DEFS, SHRIMP])
  const uc = new CreateStrategyPlanUseCase({ plans, proposals, loaders, figures, runOwned, goals } as never)
  return { uc, plans, proposals, figures }
}

describe('CreateStrategyPlanUseCase (contract C6)', () => {
  it('stores a draft with the baseline from last year, proposes strategy.adopt and links it', async () => {
    const { uc, plans, proposals, figures } = build()
    const result = await uc.execute('TC', createStrategyPlanSchema.parse(body()))
    expect(result).toEqual({ existing: false, id: PLAN_ID, proposalId: 'prop-1', dropped: [] })
    expect(figures).toHaveBeenCalledWith('TC', '2025-Q4')
    expect(plans.insertDraftIfNone).toHaveBeenCalledWith(
      expect.objectContaining({
        htxCode: 'TC',
        season: '2026-Q4',
        goals: [{ key: 'yield_kg', label_vi: 'Sản lượng', unit_vi: 'kg', baseline: 1000, target: 1050, direction: 'up', cumulative: true }],
        warnings: [],
      })
    )
    const created = (proposals.create.mock.calls[0] as unknown[])[0] as Record<string, any>
    expect(created).toMatchObject({ agent: 'strategy', kind: 'strategy.adopt', payload: { plan_id: PLAN_ID }, origin: 'agent' })
    expect(created.evidence.rows).toEqual([expect.objectContaining({ table: 'strategy_plans', id: PLAN_ID })])
    expect(plans.linkProposal).toHaveBeenCalledWith('TC', PLAN_ID, 'prop-1')
  })

  it('a target below last year carries the warning (W-2)', async () => {
    const { uc, plans } = build()
    await uc.execute('TC', createStrategyPlanSchema.parse(body({ goals: [{ key: 'yield_kg', target: 900 }, { key: 'diseased_parcel_rate', target: 12 }] })))
    expect(plans.insertDraftIfNone).toHaveBeenCalledWith(
      expect.objectContaining({
        warnings: ['Mục tiêu Sản lượng thấp hơn cùng kỳ năm trước', 'Mục tiêu Thửa có bệnh thấp hơn cùng kỳ năm trước'],
      })
    )
  })

  it('answers existing when the season already has a draft and proposes nothing (W-3)', async () => {
    const { uc, proposals } = build({ insert: null })
    expect(await uc.execute('TC', createStrategyPlanSchema.parse(body()))).toEqual({ existing: true })
    expect(proposals.create).not.toHaveBeenCalled()
  })

  it('stores a plugin goal with its snapshot, and refuses a key the cooperative does not have with 422 UNKNOWN_GOAL', async () => {
    const { uc, plans } = build()
    await uc.execute('TC', createStrategyPlanSchema.parse(body({ goals: [{ key: 'shrimp-farm.harvest_kg', target: 600, label_vi: 'x', baseline: 1 }] })))
    expect(plans.insertDraftIfNone).toHaveBeenCalledWith(
      expect.objectContaining({ goals: [{ key: 'shrimp-farm.harvest_kg', label_vi: 'Sản lượng tôm', unit_vi: 'kg', baseline: 500, target: 600, direction: 'up', cumulative: true }] })
    )
    plans.insertDraftIfNone.mockClear()
    for (const key of ['profit', 'dragon-fruit.intake_kg']) {
      await expect(uc.execute('TC', createStrategyPlanSchema.parse(body({ goals: [{ key, target: 1 }] })))).rejects.toMatchObject({ code: 'UNKNOWN_GOAL' })
    }
    await expect(uc.execute('TC', createStrategyPlanSchema.parse(body({ goals: [{ key: 'profit', target: 1 }] })))).rejects.toThrow(UnprocessableError)
    expect(plans.insertDraftIfNone).not.toHaveBeenCalled()
  })

  it('a plugin goal whose baseline cannot be read is dropped and named, the other goals still plan', async () => {
    const { uc, plans } = build()
    const noPlugin = jest.fn(async () => ({ ...lastYear, 'shrimp-farm.harvest_kg': null }))
    const flaky = new CreateStrategyPlanUseCase({ ...(uc as never as { deps: object }).deps, figures: noPlugin } as never)
    const result = await flaky.execute(
      'TC',
      createStrategyPlanSchema.parse(body({ goals: [{ key: 'yield_kg', target: 1050 }, { key: 'shrimp-farm.harvest_kg', target: 600 }] }))
    )
    expect(result).toEqual({ existing: false, id: PLAN_ID, proposalId: 'prop-1', dropped: ['shrimp-farm.harvest_kg'] })
    expect(plans.insertDraftIfNone).toHaveBeenCalledWith(
      expect.objectContaining({ goals: [expect.objectContaining({ key: 'yield_kg', baseline: 1000, target: 1050 })] })
    )
  })

  it('when every goal is dropped it answers 422 NO_USABLE_GOALS with the keys and stores nothing', async () => {
    const { uc, plans, proposals } = build()
    const noPlugin = jest.fn(async () => ({ ...lastYear, 'shrimp-farm.harvest_kg': null }))
    const flaky = new CreateStrategyPlanUseCase({ ...(uc as never as { deps: object }).deps, figures: noPlugin } as never)
    await expect(flaky.execute('TC', createStrategyPlanSchema.parse(body({ goals: [{ key: 'shrimp-farm.harvest_kg', target: 600 }] })))).rejects.toMatchObject({
      code: 'NO_USABLE_GOALS',
      details: { dropped: ['shrimp-farm.harvest_kg'] },
    })
    expect(plans.insertDraftIfNone).not.toHaveBeenCalled()
    expect(proposals.create).not.toHaveBeenCalled()
  })

  it('refuses a goal with no figure for last year: missing data is not a target', async () => {
    const { uc, plans } = build()
    await expect(uc.execute('TC', createStrategyPlanSchema.parse(body({ goals: [{ key: 'shop_revenue_vnd', target: 100 }] })))).rejects.toThrow(ValidationError)
    expect(plans.insertDraftIfNone).not.toHaveBeenCalled()
  })

  it('a plan without goals is allowed: no data, only priorities and initiatives (A-2)', async () => {
    const { uc } = build()
    expect(await uc.execute('TC', createStrategyPlanSchema.parse(body({ goals: [] })))).toMatchObject({ existing: false })
  })

  it('removes the draft again when the proposal cannot be made', async () => {
    const { uc, plans, proposals } = build()
    proposals.create.mockRejectedValueOnce(new ValidationError('INVALID_EVIDENCE'))
    await expect(uc.execute('TC', createStrategyPlanSchema.parse(body()))).rejects.toThrow(ValidationError)
    expect(plans.remove).toHaveBeenCalledWith('TC', PLAN_ID)
    expect(plans.linkProposal).not.toHaveBeenCalled()
  })

  it('refuses a run that is not the cooperative’s', async () => {
    const { uc, plans } = build({ runOwned: false })
    await expect(
      uc.execute('TC', createStrategyPlanSchema.parse(body({ run_id: '00000000-0000-4000-8000-0000000000c1' })))
    ).rejects.toThrow(ValidationError)
    expect(plans.insertDraftIfNone).not.toHaveBeenCalled()
  })
})

describe('createStrategyPlanSchema limits', () => {
  it.each([
    ['a season that is not a quarter', { season: '2026-Q5' }],
    ['six priorities', { priorities: ['a', 'b', 'c', 'd', 'e', 'f'] }],
    ['a priority over 160 characters', { priorities: ['x'.repeat(161)] }],
    ['six initiatives', { initiatives: Array.from({ length: 6 }, () => ({ kind: 'training', title_vi: 'x' })) }],
    ['an unknown initiative kind', { initiatives: [{ kind: 'loan', title_vi: 'x' }] }],
    ['a goal key of no valid shape', { goals: [{ key: 'Not A Key', target: 1 }] }],
    ['the same goal twice', { goals: [{ key: 'yield_kg', target: 1 }, { key: 'yield_kg', target: 2 }] }],
    ['a negative target', { goals: [{ key: 'yield_kg', target: -1 }] }],
  ])('refuses %s', (_name, over) => {
    expect(createStrategyPlanSchema.safeParse(body(over)).success).toBe(false)
  })
})

describe('StrategyInputsUseCase (contract C6)', () => {
  it('answers the three figure sets, the adopted plan and whether a draft exists', async () => {
    const figures = jest.fn(async (_htx: string, season: string) => ({ figures: { ...lastYear, yield_kg: Number(season.slice(0, 4)) }, warnings: season === '2025-Q1' ? ['shrimp-farm: không đọc được số liệu'] : [] }))
    const demand = { sessions: 2, complaints: 1, top_products: [], top_intents: [], requests_vi: ['hỏi giá'] }
    const demandFn = jest.fn(async () => demand)
    const plans = {
      adoptedFor: jest.fn(async () => ({ id: PLAN_ID, season: '2026-Q4' })),
      draftExists: jest.fn(async () => true),
    }
    const inputs = await new StrategyInputsUseCase({ plans, figures, goals: async () => [...CORE_GOAL_DEFS, SHRIMP], demand: demandFn } as never).execute('TC', '2026-Q1')
    expect(figures.mock.calls.map((c) => c[1])).toEqual(['2026-Q1', '2025-Q1', '2025-Q4'])
    expect(inputs).toEqual({
      season: '2026-Q1',
      goals: [
        { key: 'journal_on_time_rate', label_vi: 'Nhật ký đúng hạn', unit_vi: '%', direction: 'up', cumulative: false },
        { key: 'shrimp-farm.harvest_kg', label_vi: 'Sản lượng tôm', unit_vi: 'kg', direction: 'up', cumulative: true },
      ],
      current: { ...lastYear, yield_kg: 2026 },
      last_year: { ...lastYear, yield_kg: 2025 },
      previous: { ...lastYear, yield_kg: 2025 },
      demand,
      warnings: ['shrimp-farm: không đọc được số liệu'],
      adopted: { id: PLAN_ID, season: '2026-Q4' },
      draft_exists: true,
    })
    // A11 runs on the first day of the quarter, so the demand is read for the last complete quarter (2025-Q4), Vietnam midnight to Vietnam midnight.
    expect(demandFn).toHaveBeenCalledWith('TC', new Date('2025-10-01T00:00:00+07:00'), new Date('2026-01-01T00:00:00+07:00'))
  })

  it('answers adopted null when the season has no adopted plan', async () => {
    const plans = { adoptedFor: jest.fn(async () => null), draftExists: jest.fn(async () => false) }
    const inputs = await new StrategyInputsUseCase({ plans, figures: jest.fn(async () => ({ figures: lastYear, ...noWarnings })), goals: async () => [], demand: async () => ({}) } as never).execute('TC', '2026-Q4')
    expect(inputs.adopted).toBeNull()
    expect(inputs.draft_exists).toBe(false)
  })
})
