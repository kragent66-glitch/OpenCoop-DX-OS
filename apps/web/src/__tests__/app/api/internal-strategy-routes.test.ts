/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { GET as getInputs } from '@/app/api/internal/agent/strategy/inputs/route'
import { POST as postPlan } from '@/app/api/internal/agent/strategy/plans/route'

const PLAN_ID = '00000000-0000-4000-8000-0000000000b1'
const planRow = {
  id: PLAN_ID, htxCode: 'TC', season: '2026-Q4', goals: [], priorities: [], initiatives: [], warnings: [], status: 'draft',
  proposalId: null, adoptedBy: null, adoptedAt: null, runId: null, createdAt: new Date(),
}
const plans = {
  insertDraftIfNone: jest.fn(),
  remove: jest.fn(),
  linkProposal: jest.fn(),
  findById: jest.fn(),
  adoptedFor: jest.fn(),
  draftExists: jest.fn(),
}
const proposals = { create: jest.fn(), createdSince: jest.fn() }
const figures = { yield_kg: 1000, journal_on_time_rate: null, diseased_parcel_rate: null, shop_revenue_vnd: null }

jest.mock('@/lib/api/internal-agent-auth', () => ({ requireAgentCaller: jest.fn(async () => ({ htxCode: 'TC' })) }))
jest.mock('@/infrastructure/db/agent/PrismaStrategyPlanRepository', () => ({
  PrismaStrategyPlanRepository: jest.fn().mockImplementation(() => plans),
}))
jest.mock('@/infrastructure/db/agent/PrismaProposalRepository', () => ({
  PrismaProposalRepository: jest.fn().mockImplementation(() => proposals),
}))
jest.mock('@/infrastructure/db/agent/PrismaAutopilotRepository', () => ({
  PrismaAutopilotRepository: jest.fn().mockImplementation(() => ({ get: jest.fn(async () => ({ enabled: false, unlockedKinds: [] })) })),
}))
jest.mock('@/infrastructure/db/agent/PrismaAgentRunRepository', () => ({
  PrismaAgentRunRepository: jest.fn().mockImplementation(() => ({ existsForHtx: jest.fn(async () => true) })),
}))
const demand = { sessions: 0, complaints: 0, top_products: [], top_intents: [], requests_vi: [] }
jest.mock('@/application/agent/strategy/goal-sources', () => ({
  goalContext: jest.fn(async () => ({ tea: true, apps: [] })),
  seasonFigures: jest.fn(async () => ({ figures, warnings: [] })),
  goalDefs: jest.fn(async () => [
    { key: 'yield_kg', labelVi: 'Sản lượng', unitVi: 'kg', direction: 'up', cumulative: true },
    { key: 'journal_on_time_rate', labelVi: 'Nhật ký đúng hạn', unitVi: '%', direction: 'up', cumulative: false },
  ]),
}))
jest.mock('@/infrastructure/db/workflow-core/demand-signals', () => ({ demandSignals: jest.fn(async () => demand) }))
jest.mock('@/application/telegram/telegram-services', () => ({ notifyProposalCreated: jest.fn(async () => undefined) }))
jest.mock('@/application/agent/actions/journal-evidence', () => ({
  EVIDENCE_LOADERS: { strategy_plans: jest.fn(async () => ({ id: 'x' })) },
  isEvidenceStale: jest.fn(),
}))
jest.mock('@/application/agent/actions/strategy-evidence', () => ({ strategyPlanValues: jest.fn(() => ({ id: 'x' })) }))

function post(body: unknown) {
  return new Request('http://localhost/api/internal/agent/strategy/plans', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}
const valid = { season: '2026-Q4', goals: [{ key: 'yield_kg', target: 1050 }], priorities: ['Tăng Sản lượng'], initiatives: [], run_id: null }

// The frozen feature under test runs only with the labs switch on (ADR 0005).
const previousLabs = process.env.DXOS_LABS
beforeEach(() => {
  process.env.DXOS_LABS = '1'
})
afterEach(() => {
  if (previousLabs === undefined) delete process.env.DXOS_LABS
  else process.env.DXOS_LABS = previousLabs
})

describe('POST /api/internal/agent/strategy/plans', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    plans.insertDraftIfNone.mockResolvedValue({ id: PLAN_ID })
    plans.findById.mockResolvedValue(planRow)
    proposals.create.mockResolvedValue({ id: 'prop-1' })
    proposals.createdSince.mockResolvedValue(false)
  })

  it('answers 201 with the plan id and its proposal id, under data', async () => {
    const res = await postPlan(post(valid), {} as never)
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ data: { id: PLAN_ID, proposal_id: 'prop-1', dropped: [] } })
  })

  it('answers 200 existing when the season already has a draft', async () => {
    plans.insertDraftIfNone.mockResolvedValueOnce(null)
    const res = await postPlan(post(valid), {} as never)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: { existing: true } })
  })

  it('answers 422 UNKNOWN_GOAL for a key the cooperative does not have, and stores nothing', async () => {
    const res = await postPlan(post({ ...valid, goals: [{ key: 'shrimp-farm.harvest_kg', target: 5 }] }), {} as never)
    expect(res.status).toBe(422)
    expect((await res.json()).error.code).toBe('UNKNOWN_GOAL')
    expect(plans.insertDraftIfNone).not.toHaveBeenCalled()
  })

  it('answers 400 for a season that is not a quarter and stores nothing', async () => {
    const res = await postPlan(post({ ...valid, season: '2026-Q9' }), {} as never)
    expect(res.status).toBe(400)
    expect(plans.insertDraftIfNone).not.toHaveBeenCalled()
  })
})

describe('GET /api/internal/agent/strategy/inputs', () => {
  it('answers the figures of the season under data', async () => {
    plans.adoptedFor.mockResolvedValue(null)
    plans.draftExists.mockResolvedValue(false)
    const res = await getInputs(new Request('http://localhost/api/internal/agent/strategy/inputs?season=2026-Q4'), {} as never)
    expect(res.status).toBe(200)
    expect((await res.json()).data).toEqual({
      season: '2026-Q4',
      goals: [
        { key: 'yield_kg', label_vi: 'Sản lượng', unit_vi: 'kg', direction: 'up', cumulative: true },
        { key: 'journal_on_time_rate', label_vi: 'Nhật ký đúng hạn', unit_vi: '%', direction: 'up', cumulative: false },
      ],
      current: figures, last_year: figures, previous: figures, demand, warnings: [], adopted: null, draft_exists: false,
    })
  })

  it('answers 400 without a quarter', async () => {
    const res = await getInputs(new Request('http://localhost/api/internal/agent/strategy/inputs'), {} as never)
    expect(res.status).toBe(400)
  })
})
