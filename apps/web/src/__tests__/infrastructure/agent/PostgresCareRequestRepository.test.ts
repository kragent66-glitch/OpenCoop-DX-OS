/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { CARE_MAX_ATTEMPTS, PostgresCareRequestRepository } from '@/infrastructure/db/agent/PostgresCareRequestRepository'

const queryRaw = jest.fn()
jest.mock('@/infrastructure/db/prisma.client', () => ({ prisma: { $queryRaw: (...args: unknown[]) => queryRaw(...args) } }))

function sqlOf(call: unknown[]): { text: string; values: unknown[] } {
  const strings = call[0] as string[]
  const values = call.slice(1)
  return { text: strings.reduce((acc, part, i) => acc + part + (i < values.length ? '?' : ''), '').replace(/\s+/g, ' '), values }
}

const row = {
  id: 'r-1', htx_code: 'TC', session_id: 's-1', text: 'giá chè?', grounding: { products: [] }, status: 'claimed',
  created_at: new Date('2026-12-02T10:00:00Z'), claimed_at: new Date('2026-12-02T10:00:01Z'), finished_at: null,
}
const repo = new PostgresCareRequestRepository()
beforeEach(() => jest.clearAllMocks())

describe('PostgresCareRequestRepository', () => {
  it('care is off unless the cooperative has a customer_care row that is enabled', async () => {
    queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ enabled: false }]).mockResolvedValueOnce([{ enabled: true }])
    expect(await repo.isCareEnabled('TC')).toBe(false)
    expect(await repo.isCareEnabled('TC')).toBe(false)
    expect(await repo.isCareEnabled('TC')).toBe(true)
    const { text, values } = sqlOf(queryRaw.mock.calls[0])
    expect(text).toContain('FROM platform.agent_settings WHERE htx_code = ? AND agent = ?')
    expect(values).toEqual(['TC', 'customer_care'])
  })

  it('queues only for a session of the same cooperative', async () => {
    queryRaw.mockResolvedValueOnce([{ id: 'r-1' }])
    expect(await repo.enqueue({ htxCode: 'TC', sessionId: 's-1', text: 'giá chè?', grounding: { products: [] } })).toBe('r-1')
    const { text, values } = sqlOf(queryRaw.mock.calls[0])
    expect(text).toContain('INSERT INTO platform.care_requests')
    expect(text).toContain('FROM platform.chat_sessions WHERE id = ?::uuid AND htx_code = ?')
    expect(values).toEqual(expect.arrayContaining(['s-1', 'TC', 'giá chè?', '{"products":[]}']))
    queryRaw.mockResolvedValueOnce([])
    expect(await repo.enqueue({ htxCode: 'OTHER', sessionId: 's-1', text: 'x', grounding: {} })).toBeNull()
  })

  it('claims the oldest pending of the cooperative with SKIP LOCKED', async () => {
    queryRaw.mockResolvedValueOnce([row])
    const now = new Date('2026-12-02T10:00:01Z')
    const out = await repo.claim('TC', 3, now)
    const { text, values } = sqlOf(queryRaw.mock.calls[0])
    expect(text).toContain("status = 'pending'")
    expect(text).toContain('FOR UPDATE SKIP LOCKED')
    expect(text).toContain('ORDER BY created_at, id')
    expect(text).toContain('attempts = attempts + 1')
    expect(text).toContain('attempts < ?')
    expect(values).toEqual(expect.arrayContaining(['TC', 3, now]))
    expect(values).toContain(CARE_MAX_ATTEMPTS)
    expect(out[0]).toMatchObject({ id: 'r-1', sessionId: 's-1', grounding: { products: [] }, status: 'claimed' })
  })

  it('finishes only a claimed request of the cooperative and blanks the text', async () => {
    queryRaw.mockResolvedValueOnce([{ id: 'r-1' }])
    expect(await repo.finish('r-1', 'TC', 'done')).toBe(true)
    const { text, values } = sqlOf(queryRaw.mock.calls[0])
    expect(text).toContain("text = ''")
    expect(text).toContain("status = 'claimed'")
    expect(values).toEqual(expect.arrayContaining(['done', 'r-1', 'TC']))
    queryRaw.mockResolvedValueOnce([])
    expect(await repo.finish('r-1', 'TC', 'failed')).toBe(false)
  })

  it('expires pending and claimed requests older than the cut-off and blanks the text', async () => {
    queryRaw.mockResolvedValueOnce([{ id: 'r-1', htx_code: 'TC', session_id: 's-1' }])
    const cutoff = new Date('2026-12-02T10:00:00Z')
    expect(await repo.expireOlderThan(cutoff)).toEqual([{ id: 'r-1', htxCode: 'TC', sessionId: 's-1' }])
    const { text, values } = sqlOf(queryRaw.mock.calls[0])
    expect(text).toContain("status IN ('pending', 'claimed') AND created_at < ?")
    expect(text).toContain("text = ''")
    expect(text).toContain('IS NULL OR htx_code = ?')
    expect(values).toEqual([cutoff, null, null])
  })

  it('expires only one cooperative when given its code', async () => {
    queryRaw.mockResolvedValueOnce([])
    await repo.expireOlderThan(new Date('2026-12-02T10:00:00Z'), 'TC')
    expect(sqlOf(queryRaw.mock.calls[0]).values.slice(1)).toEqual(['TC', 'TC'])
  })

  it('deletes only finished requests (done, failed, expired) of the cooperative older than the cut-off', async () => {
    queryRaw.mockResolvedValueOnce([{ n: 4 }])
    const cutoff = new Date('2026-11-25T10:00:00Z')
    expect(await repo.deleteFinishedBefore('TC', cutoff)).toBe(4)
    const { text, values } = sqlOf(queryRaw.mock.calls[0])
    expect(text).toContain('DELETE FROM platform.care_requests')
    expect(text).toContain("htx_code = ? AND status IN ('done', 'failed', 'expired') AND finished_at < ?")
    expect(values).toEqual(['TC', cutoff])
  })

  it('puts only a claimed request of the cooperative back to pending', async () => {
    queryRaw.mockResolvedValueOnce([{ id: 'r-1' }])
    expect(await repo.requeue('r-1', 'TC')).toBe(true)
    const { text, values } = sqlOf(queryRaw.mock.calls[0])
    expect(text).toContain("status = 'pending', claimed_at = NULL, attempts = GREATEST(attempts - 1, 0)")
    expect(text).toContain("htx_code = ? AND status = 'claimed'")
    expect(values).toEqual(['r-1', 'TC'])
  })
})
