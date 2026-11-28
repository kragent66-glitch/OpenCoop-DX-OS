// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { Proposal } from '@/domain/agent/proposal'

export type JournalReviewVerdict = 'pass' | 'flag'

/**
 * A1's open verdict per journal entry, from its open proposals: `journal.approve` passes the entries it names,
 * `journal.reject` flags them. A flag wins when an entry has both.
 */
export function journalReviewVerdicts(proposals: Proposal[]): Record<string, JournalReviewVerdict> {
  const verdicts: Record<string, JournalReviewVerdict> = {}
  for (const proposal of proposals) {
    if (proposal.agent !== 'journal-review') continue
    const verdict: JournalReviewVerdict | null = proposal.kind === 'journal.approve' ? 'pass' : proposal.kind === 'journal.reject' ? 'flag' : null
    if (!verdict) continue
    for (const row of proposal.evidence?.rows ?? []) {
      if (row.table !== 'journal_entries') continue
      if (verdict === 'flag' || !verdicts[row.id]) verdicts[row.id] = verdict
    }
  }
  return verdicts
}
