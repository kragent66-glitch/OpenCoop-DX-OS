/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { AgentAppRecord } from '@/application/agent/app-actions/AppActionCatalog'
import { canonicalJson, evidenceDigest, sha256Hex } from '@/domain/agent/evidence'

let mockApps: AgentAppRecord[] = []
jest.mock('@/application/agent/app-actions/default-app-actions', () => ({
  appActionCatalog: new (jest.requireActual('@/application/agent/app-actions/AppActionCatalog').AppActionCatalog)(
    { listAgentApps: async () => mockApps, expireOrphaned: async () => 0 },
    jest.fn(),
    0
  ),
  appActorCheck: jest.fn(),
}))

const create = jest.fn()
jest.mock('@/infrastructure/db/agent/PrismaProposalRepository', () => ({
  PrismaProposalRepository: jest.fn().mockImplementation(() => ({ create, createdSince: jest.fn(async () => false) })),
}))
jest.mock('@/infrastructure/db/agent/PrismaAutopilotRepository', () => ({ PrismaAutopilotRepository: jest.fn() }))
jest.mock('@/infrastructure/db/agent/PrismaAgentRunRepository', () => ({ PrismaAgentRunRepository: jest.fn() }))
jest.mock('@/application/telegram/telegram-services', () => ({ notifyProposalCreated: jest.fn(async () => undefined) }))
jest.mock('@/lib/api/internal-agent-auth', () => ({ requireAgentCaller: jest.fn(async () => ({ sub: 'sa', azp: 'dxos-agent-st', htxCode: 'ST', roles: ['agent'] })) }))

import { POST as postProposal } from '@/app/api/internal/agent/proposals/route'

const shrimp: AgentAppRecord = {
  appId: 'shrimp-farm',
  htxCodes: ['ST'],
  agent: {
    actions: [
      {
        name: 'record_feeding', title_vi: 'Ghi cho ăn', risk: 'medium', approver_roles: ['manager'], path: '/a',
        guardrails: { bounds: { amount_kg: { max: 200, reason_vi: 'Lượng cho ăn tối đa 200 kg một lần.' } } },
        payload: { type: 'object', required: ['amount_kg'], additionalProperties: false, properties: { amount_kg: { type: 'number', minimum: 0 } } },
      },
    ],
  },
}

const body = (amount_kg: number) => {
  const payload = { amount_kg }
  const row = { table: 'app:shrimp-farm', id: 'A1', sha256: sha256Hex(canonicalJson(payload)) }
  return { agent: 'app:shrimp-farm', kind: 'app.shrimp-farm.record_feeding', payload, reason_vi: 'Cho ăn', evidence: { rows: [row], sha256: evidenceDigest([row]) } }
}
const post = (b: unknown) => postProposal(new Request('http://web/api/internal/agent/proposals', { method: 'POST', body: JSON.stringify(b) }), undefined)

beforeEach(() => {
  mockApps = [shrimp]
  create.mockReset()
  create.mockResolvedValue({ id: 'new' })
})

it('a payload over a bound answers 400 POLICY_BLOCKED with the reasons and creates nothing', async () => {
  const res = await post(body(250))
  expect(res.status).toBe(400)
  expect(await res.json()).toEqual({
    error: {
      code: 'POLICY_BLOCKED',
      message: 'Lượng cho ăn tối đa 200 kg một lần.',
      reasons: [{ rule: 'bounds', reason_vi: 'Lượng cho ăn tối đa 200 kg một lần.' }],
    },
  })
  expect(create).not.toHaveBeenCalled()
})

it('a payload inside the bound is created with its stored policy', async () => {
  const res = await post(body(20))
  expect(res.status).toBe(201)
  expect(create.mock.calls[0][0].policy.verdicts).toEqual([expect.objectContaining({ rule: 'bounds', outcome: 'allow' })])
})
