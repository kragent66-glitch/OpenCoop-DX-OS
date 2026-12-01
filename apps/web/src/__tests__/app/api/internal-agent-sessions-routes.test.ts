/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { GET as getSummaries, POST as postSummary } from '@/app/api/internal/agent/sessions/summaries/route'
import { POST as postRetention } from '@/app/api/internal/agent/sessions/retention/route'
import { POST as postIdleScan } from '@/app/api/internal/agent/sessions/idle-scan/route'
import { ForbiddenError } from '@/domain/errors'
import { requireAgentCaller } from '@/lib/api/internal-agent-auth'

const listUnsummarized = jest.fn()
const saveSummary = jest.fn()
const deleteMessagesOlderThan = jest.fn()
const existsForHtx = jest.fn()
const notifyIdleSessions = jest.fn()
const closeStaleHandedOff = jest.fn()
const deleteFinishedBefore = jest.fn()

jest.mock('@/lib/api/internal-agent-auth', () => ({ requireAgentCaller: jest.fn() }))
jest.mock('@/infrastructure/db/agent/PostgresChatSessionRepository', () => ({
  PostgresChatSessionRepository: jest.fn().mockImplementation(() => ({
    listUnsummarized: (...a: unknown[]) => listUnsummarized(...a),
    saveSummary: (...a: unknown[]) => saveSummary(...a),
    deleteMessagesOlderThan: (...a: unknown[]) => deleteMessagesOlderThan(...a),
    notifyIdleSessions: (...a: unknown[]) => notifyIdleSessions(...a),
    closeStaleHandedOff: (...a: unknown[]) => closeStaleHandedOff(...a),
  })),
}))
jest.mock('@/infrastructure/db/agent/PostgresCareRequestRepository', () => ({
  PostgresCareRequestRepository: jest.fn().mockImplementation(() => ({ deleteFinishedBefore: (...a: unknown[]) => deleteFinishedBefore(...a) })),
}))
jest.mock('@/infrastructure/db/agent/PrismaAgentRunRepository', () => ({
  PrismaAgentRunRepository: jest.fn().mockImplementation(() => ({ existsForHtx: (...a: unknown[]) => existsForHtx(...a) })),
}))

const SESSION = '3f2b1c2e-8a5d-4c1b-9d57-0c8e8b0a1f11'
const RUN = '9d1c7a52-4b3e-4f60-8f0a-2a6b7c8d9e10'
const get = (query = '') => getSummaries(new Request(`http://web/api/internal/agent/sessions/summaries${query}`), undefined)
const post = (body: unknown) =>
  postSummary(new Request('http://web/api/internal/agent/sessions/summaries', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }), undefined)
const retention = () => postRetention(new Request('http://web/api/internal/agent/sessions/retention', { method: 'POST' }), undefined)

describe('Internal agent chat session routes', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(requireAgentCaller as jest.Mock).mockResolvedValue({ sub: 'sa-st', azp: 'dxos-agent-st', htxCode: 'ST', roles: ['agent'] })
  })

  test('all three refuse a caller that fails the gateway or token check, before touching the database', async () => {
    ;(requireAgentCaller as jest.Mock).mockRejectedValue(new ForbiddenError('INTERNAL_GATEWAY_REQUIRED'))
    expect((await get()).status).toBe(403)
    expect((await post({})).status).toBe(403)
    expect((await retention()).status).toBe(403)
    expect(listUnsummarized).not.toHaveBeenCalled()
    expect(saveSummary).not.toHaveBeenCalled()
    expect(deleteMessagesOlderThan).not.toHaveBeenCalled()
  })

  test('GET lists for the cooperative of the token, clamps limit to 1..20 (default 5) and maps the slices', async () => {
    listUnsummarized.mockResolvedValue([
      { sessionId: SESSION, htxCode: 'ST', workflowKind: 'intake', previousSummary: 'cũ', fromTurn: 3, toTurn: 10, turns: [{ turnIndex: 3, role: 'user', content: 'ao A1' }] },
    ])
    const res = await get('?htx_code=OTHER')
    expect(listUnsummarized).toHaveBeenLastCalledWith('ST', 8, 5, 20)
    expect(await res.json()).toEqual({
      data: { sessions: [{ session_id: SESSION, workflow_kind: 'intake', previous_summary: 'cũ', from_turn: 3, to_turn: 10, turns: [{ turn_index: 3, role: 'user', content: 'ao A1' }] }] },
    })
    await get('?limit=99')
    expect(listUnsummarized).toHaveBeenLastCalledWith('ST', 8, 20, 20)
    await get('?limit=0')
    expect(listUnsummarized).toHaveBeenLastCalledWith('ST', 8, 5, 20)
  })

  test('POST validates the body: a bad uuid, an empty or 1201-character summary and a non-positive turn are 400', async () => {
    for (const bad of [
      'not json',
      { session_id: 'x', summary: 's', summarized_turn: 8 },
      { session_id: SESSION, summary: '   ', summarized_turn: 8 },
      { session_id: SESSION, summary: 'a'.repeat(1201), summarized_turn: 8 },
      { session_id: SESSION, summary: 's', summarized_turn: 0 },
    ]) {
      expect((await post(bad)).status).toBe(400)
    }
    expect(saveSummary).not.toHaveBeenCalled()
  })

  test('POST refuses a run id that is not a run of this cooperative with 400 INVALID_RUN_ID', async () => {
    existsForHtx.mockResolvedValue(false)
    const res = await post({ session_id: SESSION, summary: 's', summarized_turn: 8, run_id: RUN })
    expect(res.status).toBe(400)
    expect(JSON.stringify(await res.json())).toContain('INVALID_RUN_ID')
    expect(existsForHtx).toHaveBeenCalledWith('ST', RUN)
    expect(saveSummary).not.toHaveBeenCalled()
  })

  test('POST stores a summary of up to 1200 characters, and answers 404 for another cooperative or a stale write', async () => {
    saveSummary.mockResolvedValueOnce(true)
    expect((await post({ session_id: SESSION, summary: 'a'.repeat(1200), summarized_turn: 8 })).status).toBe(200)
    expect(saveSummary).toHaveBeenCalledWith('ST', SESSION, 'a'.repeat(1200), 8)
    saveSummary.mockResolvedValueOnce(false)
    expect((await post({ session_id: SESSION, summary: 's', summarized_turn: 2 })).status).toBe(404)
  })

  test('POST stores the four-part summary of a customer session next to the text, and refuses a part that is too long, missing or extra', async () => {
    const parts = { chu_de: 'Giá chè Shan', yeu_cau: 'Mua 2 hộp', trang_thai: 'Chờ báo giá', viec_can_lam: 'Gọi lại khách' }
    saveSummary.mockResolvedValue(true)
    expect((await post({ session_id: SESSION, summary: 'Giá chè Shan', summarized_turn: 8, summary_parts: { ...parts, chu_de: 'a'.repeat(300) } })).status).toBe(200)
    expect(saveSummary).toHaveBeenLastCalledWith('ST', SESSION, 'Giá chè Shan', 8, { ...parts, chu_de: 'a'.repeat(300) })
    saveSummary.mockClear()
    for (const bad of [
      { ...parts, chu_de: 'a'.repeat(301) },
      { ...parts, viec_can_lam: '   ' },
      { chu_de: 'a', yeu_cau: 'b', trang_thai: 'c' },
      { ...parts, extra: 'x' },
      'not an object',
    ]) {
      expect((await post({ session_id: SESSION, summary: 's', summarized_turn: 8, summary_parts: bad })).status).toBe(400)
    }
    expect(saveSummary).not.toHaveBeenCalled()
  })

  test('retention deletes the messages older than 90 days of the cooperative of the token and returns the count', async () => {
    deleteMessagesOlderThan.mockResolvedValue(7)
    deleteFinishedBefore.mockResolvedValue(3)
    const res = await retention()
    expect(await res.json()).toEqual({ data: { deleted: 7, care_requests_deleted: 3 } })
    // Finished care requests (they still hold the grounding) go after 7 days.
    const [careHtx, careCutoff] = deleteFinishedBefore.mock.calls[0] as [string, Date]
    expect(careHtx).toBe('ST')
    expect((Date.now() - careCutoff.getTime()) / 86_400_000).toBeCloseTo(7, 1)
    const [htx, cutoff] = deleteMessagesOlderThan.mock.calls[0] as [string, Date]
    expect(htx).toBe('ST')
    const days = (Date.now() - cutoff.getTime()) / 86_400_000
    expect(days).toBeGreaterThan(89.99)
    expect(days).toBeLessThan(90.01)
  })

  test('idle scan refuses an unauthenticated caller, and asks for sessions waiting 4 hours in the cooperative of the token', async () => {
    ;(requireAgentCaller as jest.Mock).mockRejectedValueOnce(new ForbiddenError('INTERNAL_GATEWAY_REQUIRED'))
    expect((await postIdleScan(new Request('http://web/api/internal/agent/sessions/idle-scan', { method: 'POST' }), undefined)).status).toBe(403)
    expect(notifyIdleSessions).not.toHaveBeenCalled()
    notifyIdleSessions.mockResolvedValue(2)
    closeStaleHandedOff.mockResolvedValue(1)
    const res = await postIdleScan(new Request('http://web/api/internal/agent/sessions/idle-scan', { method: 'POST' }), undefined)
    expect(await res.json()).toEqual({ data: { notified: 2, closed: 1 } })
    const [closeHtx, cutoff] = closeStaleHandedOff.mock.calls[0] as [string, Date]
    expect(closeHtx).toBe('ST')
    expect((Date.now() - cutoff.getTime()) / 86_400_000).toBeCloseTo(7, 2)
    const [htx, before] = notifyIdleSessions.mock.calls[0] as [string, Date]
    expect(htx).toBe('ST')
    expect((Date.now() - before.getTime()) / 3_600_000).toBeCloseTo(4, 2)
  })
})
