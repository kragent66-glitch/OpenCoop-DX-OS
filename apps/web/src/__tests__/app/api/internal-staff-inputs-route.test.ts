/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { GET } from '@/app/api/internal/agent/staff/inputs/route'

const list = jest.fn(async () => [])
jest.mock('@/lib/api/internal-agent-auth', () => ({ requireAgentCaller: jest.fn(async () => ({ htxCode: 'TC' })) }))
jest.mock('@/infrastructure/db/agent/PrismaProposalRepository', () => ({ PrismaProposalRepository: jest.fn().mockImplementation(() => ({ list: (...a: unknown[]) => (list as (...x: unknown[]) => unknown)(...a) })) }))
jest.mock('@/infrastructure/db/agent/PrismaCampaignCandidateSource', () => ({ PrismaCampaignCandidateSource: jest.fn().mockImplementation(() => ({ parcelsByIdsOrCodes: async () => [] })) }))
jest.mock('@/infrastructure/db/agent/PrismaStaffSyncRepository', () => ({
  PrismaStaffSyncRepository: jest.fn().mockImplementation(() => ({ activeRoster: async () => [{ staffRef: 'E1', name: 'Lan', department: null, active: true }], attendance: async () => 4 })),
}))

jest.mock('@/infrastructure/db/agent/PostgresChatSessionRepository', () => ({ PostgresChatSessionRepository: jest.fn().mockImplementation(() => ({ careTaskCandidates: async () => [] })) }))
jest.mock('@/infrastructure/db/agent/PostgresStaffTaskRepository', () => ({ PostgresStaffTaskRepository: jest.fn().mockImplementation(() => ({ openCountByAssignee: async () => new Map([['roster:E1', 3]]) })) }))
const listUsersByRole = jest.fn(async () => {
  throw new Error('keycloak down')
})
jest.mock('@/infrastructure/db/auth/keycloak-admin.adapter', () => ({ KeycloakAdminAdapter: jest.fn().mockImplementation(() => ({ listUsersByRole: (...a: unknown[]) => (listUsersByRole as (...x: unknown[]) => unknown)(...a) })) }))

describe('GET /api/internal/agent/staff/inputs', () => {
  it('answers the inputs of the token cooperative under data', async () => {
    const res = await GET(new Request('http://localhost/api/internal/agent/staff/inputs'), {} as never)
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({ proposals: [], roster: [{ staff_ref: 'E1', name: 'Lan', department: null, active: true }], attendance: { present: 4 } })
    expect(list).toHaveBeenCalledWith('TC', expect.anything())
  })

  it('still answers 200 with the roster only when Keycloak fails, and adds care and assignees', async () => {
    const res = await GET(new Request('http://localhost/api/internal/agent/staff/inputs'), {} as never)
    expect(res.status).toBe(200)
    const data = (await res.json()).data
    expect(data.care).toEqual([])
    expect(data.assignees).toEqual([{ kind: 'roster', ref: 'E1', name: 'Lan', department: null, open_tasks: 3 }])
  })
})
