/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { appActionCatalog } from '@/application/agent/app-actions/default-app-actions'
import { ListProposalsUseCase } from '@/application/agent/ListProposalsUseCase'
import type { Proposal } from '@/domain/agent/proposal'

const def = (kind: string, approverRoles: string[]) => ({ kind, approverRoles })
const p = (kind: string) => ({ id: kind, kind }) as unknown as Proposal

describe('ListProposalsUseCase', () => {
  const repo = { list: jest.fn(async (_htx: string, _filter: unknown) => [p('journal.approve')]) }

  beforeEach(() => {
    repo.list.mockClear()
    jest.spyOn(appActionCatalog, 'ensure').mockResolvedValue(undefined)
    jest.spyOn(appActionCatalog, 'listFor').mockReturnValue([
      def('app.ledger.settlement.draft', ['accountant', 'manager']),
      def('app.farm.note.add', ['manager', 'officer']),
    ] as never)
  })
  afterEach(() => jest.restoreAllMocks())

  it('gives a manager the whole inbox, with no kind filter', async () => {
    await new ListProposalsUseCase(repo).execute('TC', { view: 'open', role: 'manager', limit: 100 })
    expect(repo.list).toHaveBeenCalledWith('TC', { statuses: ['proposed'], kind: undefined, limit: 100 })
  })

  it('filters an accountant by kind in SQL, so newer rows of other kinds cannot hide an older money item', async () => {
    await new ListProposalsUseCase(repo).execute('TC', { view: 'open', role: 'accountant' })
    expect(repo.list).toHaveBeenCalledTimes(1)
    expect(repo.list).toHaveBeenCalledWith('TC', { statuses: ['proposed'], kind: undefined, kinds: ['app.ledger.settlement.draft'], limit: 100 })
  })

  it('returns nothing for an accountant when no installed action lists accountant', async () => {
    jest.spyOn(appActionCatalog, 'listFor').mockReturnValue([def('app.farm.note.add', ['manager'])] as never)
    expect(await new ListProposalsUseCase(repo).execute('TC', { view: 'open', role: 'accountant' })).toEqual([])
    expect(repo.list).not.toHaveBeenCalled()
  })
})
