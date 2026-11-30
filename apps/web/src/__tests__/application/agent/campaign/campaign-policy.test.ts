/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { AgentAppRecord } from '@/application/agent/app-actions/AppActionCatalog'
import type { CampaignItem } from '@/domain/agent/campaign'

let mockApps: AgentAppRecord[] = []
jest.mock('@/application/agent/app-actions/default-app-actions', () => ({
  appActionCatalog: new (jest.requireActual('@/application/agent/app-actions/AppActionCatalog').AppActionCatalog)(
    { listAgentApps: async () => mockApps, expireOrphaned: async () => 0 },
    jest.fn(),
    0
  ),
  appActorCheck: jest.fn(),
}))

import { ApproveCampaignUseCase } from '@/application/agent/campaign/ApproveCampaignUseCase'

const manager = { userId: 'man-1', role: 'manager' as const, htxCode: 'TC', htxProfileId: 'htx-tc' }
const CAMPAIGN_ID = '00000000-0000-4000-8000-0000000000c1'
const pid = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`

const shop: AgentAppRecord = {
  appId: 'tea-shop',
  htxCodes: ['TC'],
  agent: {
    actions: [
      { name: 'promotion.create', title_vi: 'Khuyến mãi', risk: 'medium', approver_roles: ['manager'], money: true, path: '/p', payload: { type: 'object', properties: {} } },
      { name: 'note.add', title_vi: 'Ghi chú', risk: 'low', approver_roles: ['manager'], path: '/n', payload: { type: 'object', properties: {} } },
    ],
  },
}

const item = (n: number, kind: string, risk: CampaignItem['risk'], extra: Partial<CampaignItem> = {}): CampaignItem => ({
  campaignId: CAMPAIGN_ID, proposalId: pid(n), position: n, goalKey: 'g', target: 1, kind, risk, proposalStatus: 'proposed', ...extra,
})

function run(items: CampaignItem[], decide: jest.Mock) {
  const campaigns = {
    findById: jest.fn(async () => ({ id: CAMPAIGN_ID, htxCode: 'TC', status: 'draft' })),
    items: jest.fn(async () => items),
    setStatus: jest.fn(async () => true),
  }
  const useCase = new ApproveCampaignUseCase({ campaigns: campaigns as never, decide, forward: jest.fn(async () => undefined), syncDecision: jest.fn(async () => undefined) })
  return { campaigns, result: useCase.execute(CAMPAIGN_ID, manager, 'Quản lý', 'web') }
}
const decided = (decide: jest.Mock) => decide.mock.calls.map((c) => (c[0] as { proposalId: string }).proposalId)

beforeEach(() => { mockApps = [shop] })

it('a medium money app item and a journal.approve item wait one by one; the plain items run', async () => {
  const decide = jest.fn(async () => ({ outcome: 'executed', result: {} }))
  const { campaigns, result } = run(
    [
      item(1, 'app.tea-shop.promotion.create', 'medium'),
      item(2, 'journal.approve', 'medium'),
      item(3, 'app.tea-shop.note.add', 'low'),
      item(4, 'notification.internal', 'low'),
    ],
    decide
  )
  expect(await result).toEqual({ executed: 2, waitingHigh: 0, waitingSingle: 2, forwarded: 0, failed: 0, alreadyDecided: 0 })
  expect(decided(decide)).toEqual([pid(3), pid(4)])
  expect(campaigns.setStatus).toHaveBeenCalledWith('TC', CAMPAIGN_ID, expect.objectContaining({ to: 'partial' }))
})

it('an item with a stored require_human verdict waits, a NULL policy does not (Review Focus 1)', async () => {
  const decide = jest.fn(async () => ({ outcome: 'executed', result: {} }))
  const stored = { verdicts: [{ rule: 'money' as const, outcome: 'require_human' as const, reason_vi: 'x' }], evaluated_at: 'x', digest: 'd' }
  const { result } = run([item(1, 'notification.internal', 'low', { policy: stored }), item(2, 'notification.internal', 'low', { policy: null })], decide)
  expect((await result).waitingSingle).toBe(1)
  expect(decided(decide)).toEqual([pid(2)])
})

it('an item the policy refuses at decision stays open and counts as waitingSingle, not failed', async () => {
  const decide = jest.fn(async () => ({ outcome: 'policy_blocked', reasons: [] }))
  const { campaigns, result } = run([item(1, 'notification.internal', 'low')], decide)
  expect(await result).toEqual({ executed: 0, waitingHigh: 0, waitingSingle: 1, forwarded: 0, failed: 0, alreadyDecided: 0 })
  expect(campaigns.setStatus).toHaveBeenCalledWith('TC', CAMPAIGN_ID, expect.objectContaining({ to: 'partial' }))
})

it('a campaign of only eligible items is still approved', async () => {
  const decide = jest.fn(async () => ({ outcome: 'executed', result: {} }))
  const { campaigns, result } = run([item(1, 'notification.internal', 'low')], decide)
  expect((await result).waitingSingle).toBe(0)
  expect(campaigns.setStatus).toHaveBeenCalledWith('TC', CAMPAIGN_ID, expect.objectContaining({ to: 'approved' }))
})
