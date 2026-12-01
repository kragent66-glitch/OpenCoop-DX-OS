// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ProposalInboxItem } from '@/components/features/agent/ProposalInbox'

export interface Reply {
  status?: number
  body: unknown
}

export const ok = (data: unknown): Reply => ({ body: { data } })

/** A route-based fetch mock: each call gets a reply by URL and method, so the order of calls does not matter. */
export function mockApi(handler: (url: string, init?: RequestInit) => Reply) {
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    const reply = handler(String(url), init)
    const status = reply.status ?? 200
    return { ok: status < 400, status, type: 'basic', json: async () => reply.body }
  })
  global.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

/** The campaign strip and the open list answer with nothing unless a test sets them. */
export function baseRoute(url: string, lists: ProposalInboxItem[] | null): Reply | null {
  if (url.startsWith('/api/agent/campaigns/today')) return { body: { campaign: null } }
  if (url.startsWith('/api/agent/proposals?') && lists) return ok(lists)
  return null
}

export function makeItem(overrides: Partial<ProposalInboxItem> & { id: string }): ProposalInboxItem {
  return {
    agent: 'journal-review',
    kind: 'journal.reject',
    titleVi: `Đề xuất ${overrides.id}`,
    reasonVi: 'Lý do đề xuất',
    risk: 'low',
    status: 'proposed',
    createdAt: '2026-11-24T01:00:00.000Z',
    expiresAt: '2026-11-27T01:00:00.000Z',
    preview: [],
    canDecide: true,
    editableFields: [],
    payload: {},
    evidence: { rows: [], sha256: 'x' },
    batchEligible: true,
    policy: null,
    ...overrides,
  }
}
