/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { AgentAppRecord } from '@/application/agent/app-actions/AppActionCatalog'
import { evidenceDigest } from '@/domain/agent/evidence'

let mockApps: AgentAppRecord[] = []
let mockClock = 1_000_000
const mockList = jest.fn(async () => mockApps)

jest.mock('@/application/agent/app-actions/default-app-actions', () => ({
  appActionCatalog: new (jest.requireActual('@/application/agent/app-actions/AppActionCatalog').AppActionCatalog)(
    { listAgentApps: () => mockList(), expireOrphaned: async () => 0 },
    async () => ({}),
    60_000,
    () => mockClock
  ),
}))

import { appActionCatalog } from '@/application/agent/app-actions/default-app-actions'
import { ensureAppActionsFresh } from '@/application/agent/action-catalog'
import { CreateProposalUseCase } from '@/application/agent/CreateProposalUseCase'

const KIND = 'app.shrimp-farm.notify_low_oxygen'
const shrimp: AgentAppRecord = {
  appId: 'shrimp-farm',
  htxCodes: ['ST'],
  agent: {
    actions: [
      {
        name: 'notify_low_oxygen',
        title_vi: 'Báo oxy thấp',
        risk: 'low',
        approver_roles: ['manager'],
        path: '/agent/actions/notify-low-oxygen',
        payload: { type: 'object', properties: { pond: { type: 'string', maxLength: 20 } } },
      },
    ],
  },
}
const evidence = { rows: [], sha256: evidenceDigest([]) }
const input = { htxCode: 'ST', agent: 'app:shrimp-farm', kind: KIND, payload: { pond: 'B1' }, reasonVi: 'x', evidence, origin: 'agent' as const }
const repo = { create: jest.fn(async () => ({ id: 'new' })), createdSince: jest.fn(async () => false) }

beforeEach(() => {
  mockApps = []
  mockClock += 10 * 60_000
  mockList.mockClear()
  repo.create.mockClear()
})

describe('a proposal of an app installed after the catalogue was loaded', () => {
  it('reloads once on the miss and then creates the proposal', async () => {
    await appActionCatalog.ensure()
    mockClock += 50_000
    mockApps = [shrimp]
    await expect(new CreateProposalUseCase(repo).execute(input)).resolves.toEqual({ id: 'new' })
    expect(mockList).toHaveBeenCalledTimes(2)
  })

  it('reloads at most once in 5 s however many unknown kinds arrive', async () => {
    await appActionCatalog.ensure()
    mockClock += 50_000
    const unknown = { ...input, kind: 'app.nothing.at_all' }
    await expect(new CreateProposalUseCase(repo).execute(unknown)).rejects.toThrow('UNKNOWN_KIND')
    await expect(new CreateProposalUseCase(repo).execute(unknown)).rejects.toThrow('UNKNOWN_KIND')
    expect(mockList).toHaveBeenCalledTimes(2)
  })

  it('never reloads for a known kind or a built-in kind', async () => {
    mockApps = [shrimp]
    await appActionCatalog.ensure()
    mockClock += 50_000
    mockList.mockClear()
    await new CreateProposalUseCase(repo).execute(input)
    expect(mockList).not.toHaveBeenCalled()
    await expect(new CreateProposalUseCase(repo).execute({ ...input, kind: 'lot.delete' })).rejects.toThrow('UNKNOWN_KIND')
    expect(mockList).not.toHaveBeenCalled()
  })

  it('exports the helper that ensures with a 5 s maximum age', async () => {
    await appActionCatalog.ensure()
    mockClock += 6_000
    await ensureAppActionsFresh()
    expect(mockList).toHaveBeenCalledTimes(2)
  })
})
