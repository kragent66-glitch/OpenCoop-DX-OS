/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ListProposalsUseCase } from '@/application/agent/ListProposalsUseCase'
import type { Proposal } from '@/domain/agent/proposal'

jest.mock('@/application/agent/action-catalog', () => ({
  canSeeKind: (def: { approverRoles: string[] } | undefined, role: string) => role !== 'accountant' || Boolean(def?.approverRoles.includes('accountant')),
  ensureAppActions: jest.fn(async () => undefined),
  getAction: (kind: string) =>
    ({
      'app.ledger.settlement.draft': { approverRoles: ['accountant', 'manager'] },
      'app.farm.note.add': { approverRoles: ['manager', 'officer'] },
      'journal.approve': { approverRoles: ['manager', 'officer'] },
    })[kind],
}))

const p = (kind: string) => ({ id: kind, kind }) as unknown as Proposal

describe('ListProposalsUseCase', () => {
  const rows = [p('journal.approve'), p('app.ledger.settlement.draft'), p('app.farm.note.add'), p('app.gone.x')]
  const repo = { list: jest.fn(async () => rows) }

  it('returns everything for a manager', async () => {
    expect(await new ListProposalsUseCase(repo).execute('TC', { view: 'open', role: 'manager' })).toHaveLength(4)
  })

  it('shows an accountant only the kinds that list accountant', async () => {
    const out = await new ListProposalsUseCase(repo).execute('TC', { view: 'open', role: 'accountant' })
    expect(out.map((x) => x.kind)).toEqual(['app.ledger.settlement.draft'])
  })
})
