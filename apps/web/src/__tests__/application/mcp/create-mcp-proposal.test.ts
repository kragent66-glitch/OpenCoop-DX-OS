/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { appActionCatalog } from '@/application/agent/app-actions/default-app-actions'
import { createMcpProposal } from '@/application/mcp/CreateMcpProposal'
import { ForbiddenError } from '@/domain/errors'

jest.mock('@/infrastructure/db/agent/PrismaProposalRepository', () => ({ PrismaProposalRepository: jest.fn() }))

describe('createMcpProposal', () => {
  it('refuses an accountant even for a kind that lists accountant: creating stays with manager and officer', async () => {
    jest.spyOn(appActionCatalog, 'find').mockReturnValue({ kind: 'app.ledger.settlement.issue', origins: ['agent', 'user'], approverRoles: ['accountant', 'manager'], money: true } as never)
    await expect(
      createMcpProposal({ userId: 'a1', role: 'accountant', htxCode: 'TC', htxProfileId: 'h' }, { kind: 'app.ledger.settlement.issue', payload: {}, reasonVi: 'x' })
    ).rejects.toThrow(ForbiddenError)
    jest.restoreAllMocks()
  })
})
