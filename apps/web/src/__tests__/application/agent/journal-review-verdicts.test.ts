/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { journalReviewVerdicts } from '@/application/agent/journal-review-verdicts'
import type { Proposal } from '@/domain/agent/proposal'

const proposal = (overrides: Partial<Proposal>, entryIds: string[]): Proposal =>
  ({
    agent: 'journal-review',
    kind: 'journal.reject',
    evidence: { rows: entryIds.map((id) => ({ table: 'journal_entries', id, sha256: 'x', values: {} })), sha256: 'x' },
    ...overrides,
  }) as unknown as Proposal

describe('journalReviewVerdicts', () => {
  test('an approve proposal passes its entries, a reject proposal flags them, others get no verdict', () => {
    const verdicts = journalReviewVerdicts([
      proposal({ kind: 'journal.approve' }, ['e1', 'e2']),
      proposal({ kind: 'journal.reject' }, ['e3']),
      proposal({ kind: 'notification.internal' }, ['e4']),
    ])
    expect(verdicts).toEqual({ e1: 'pass', e2: 'pass', e3: 'flag' })
  })

  test('a flag wins when an entry has both an approve and a reject', () => {
    expect(journalReviewVerdicts([proposal({ kind: 'journal.reject' }, ['e1']), proposal({ kind: 'journal.approve' }, ['e1'])])).toEqual({ e1: 'flag' })
    expect(journalReviewVerdicts([proposal({ kind: 'journal.approve' }, ['e1']), proposal({ kind: 'journal.reject' }, ['e1'])])).toEqual({ e1: 'flag' })
  })

  test('proposals of another agent are ignored', () => {
    expect(journalReviewVerdicts([proposal({ agent: 'assistant', kind: 'journal.reject' }, ['e1'])])).toEqual({})
  })
})
