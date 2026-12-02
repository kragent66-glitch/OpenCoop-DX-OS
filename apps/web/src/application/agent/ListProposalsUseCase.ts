// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ProposalRepository } from '@/domain/agent/ports/ProposalRepository'
import type { Proposal, ProposalStatus } from '@/domain/agent/proposal'
import { canSeeKind, ensureAppActions, getAction } from './action-catalog'

export type ProposalListView = 'open' | 'history'

const OPEN_STATUSES: ProposalStatus[] = ['proposed']
const HISTORY_STATUSES: ProposalStatus[] = ['approved', 'sent_to_staff_app', 'executed', 'failed', 'rejected', 'expired', 'stale']

const ACCOUNTANT_SCAN_LIMIT = 500

export class ListProposalsUseCase {
  constructor(private readonly repo: Pick<ProposalRepository, 'list'>) {}

  async execute(
    htxCode: string,
    options: { view: ProposalListView; kind?: string; limit?: number; role?: string }
  ): Promise<Proposal[]> {
    const statuses = options.view === 'open' ? OPEN_STATUSES : HISTORY_STATUSES
    const limit = options.limit ?? 100
    const filter = { statuses, kind: options.kind?.trim() || undefined }
    if (options.role !== 'accountant') return this.repo.list(htxCode, { ...filter, limit })
    // shortcut: filtered after the query, so an accountant sees only matches among the newest 500 rows; add a kind filter to the repository if that is too few.
    const rows = await this.repo.list(htxCode, { ...filter, limit: ACCOUNTANT_SCAN_LIMIT })
    await ensureAppActions(rows.map((p) => p.kind))
    return rows.filter((p) => canSeeKind(getAction(p.kind, htxCode), 'accountant')).slice(0, limit)
  }
}
