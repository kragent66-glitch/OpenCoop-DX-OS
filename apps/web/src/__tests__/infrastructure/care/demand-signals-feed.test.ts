/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { PostgresCareReplyWriter } from '@/infrastructure/db/care/PostgresCareReplyWriter'
import { PostgresWorkflowCoreStore } from '@/infrastructure/db/workflow-core/PostgresWorkflowCoreStore'

const queryRaw = jest.fn()
const executeRaw = jest.fn()
jest.mock('@/infrastructure/db/prisma.client', () => ({
  prisma: {
    $transaction: (fn: (tx: unknown) => unknown) => fn({ $executeRaw: (...a: unknown[]) => executeRaw(...a), $queryRaw: (...a: unknown[]) => queryRaw(...a) }),
    $queryRaw: (...a: unknown[]) => queryRaw(...a),
  },
}))

const sqlOf = (call: unknown[]) => {
  const strings = call[0] as string[]
  const values = call.slice(1)
  return { text: strings.reduce((acc, part, i) => acc + part + (i < values.length ? '?' : ''), '').replace(/\s+/g, ' '), values }
}

describe('A13 writer output feeds care.demand_signals', () => {
  it('the intent JSON the writer stores on an assistant turn is read by the same keys, on assistant turns, once per answer', async () => {
    queryRaw.mockResolvedValueOnce([{ status: 'open', channel: 'telegram', external_user_id: '555', turn_count: 2, assigned_to: null }])
    executeRaw.mockResolvedValue(1)
    await new PostgresCareReplyWriter().send({
      htxCode: 'TC',
      sessionId: 's-1',
      parts: [
        { text: 'Chè Shan 100g ạ.', intent: 'price', product: 'P1', productName: 'Chè Shan 100g' },
        { text: 'Giá 120.000đ ạ.', intent: 'price', product: 'P1', quickReplies: ['Còn hàng không?'] },
      ],
    })
    const inserts = executeRaw.mock.calls.map(sqlOf).filter((s) => s.text.includes('INSERT INTO platform.chat_messages'))
    expect(inserts).toHaveLength(2)
    const stored = inserts.map((s) => ({ role: s.values[3], intent: JSON.parse(s.values[5] as string) }))
    expect(stored.map((m) => m.role)).toEqual(['assistant', 'assistant'])
    expect(stored[0].intent).toMatchObject({ intent: 'price', product: 'P1', product_name: 'Chè Shan 100g' })

    queryRaw.mockReset()
    queryRaw.mockResolvedValue([])
    await new PostgresWorkflowCoreStore().demandSignals('TC', new Date())
    const reads = queryRaw.mock.calls.map(sqlOf)
    // The product is read by its rendered name (never the catalogue id), with a fixed fallback for a turn that has none.
    expect(reads.map((r) => r.values[0])).toEqual(['product_name', 'intent'])
    expect(reads[0].values).toContain('sản phẩm không rõ')
    expect(reads[0].text).toContain("m.intent ->> 'product' IS NOT NULL")
    for (const read of reads) {
      expect(read.text).toContain("m.role = 'assistant'")
      expect(read.text).toContain('m.htx_code = ?')
      // Counts the first part of an answer only.
      expect(read.text).toContain("p.turn_index = m.turn_index - 1 AND p.role = 'assistant' AND p.intent IS NOT NULL")
      // The keys it reads are the keys the writer stored.
      expect(Object.keys(stored[0].intent)).toContain(read.values[0] as string)
    }
  })
})

describe('care.demand_signals output (pinned before the query was shared with A11)', () => {
  it('returns only products and intents, in the shape the weekly op reads, from exactly two queries', async () => {
    queryRaw.mockReset()
    queryRaw
      .mockResolvedValueOnce([{ name: 'Chè Shan 100g', count: 4 }])
      .mockResolvedValueOnce([{ name: 'price', count: 3 }])
    const out = await new PostgresWorkflowCoreStore().demandSignals('TC', new Date('2026-12-01T00:00:00Z'))
    expect(out).toEqual({ products: [{ name: 'Chè Shan 100g', count: 4 }], intents: [{ name: 'price', count: 3 }] })
    expect(queryRaw).toHaveBeenCalledTimes(2)
  })
})

describe('demandSignals for a quarter (A11, contract C6)', () => {
  it('adds the session totals and masked requests to the shared counts', async () => {
    const { demandSignals, maskCustomerText } = await import('@/infrastructure/db/workflow-core/demand-signals')
    queryRaw.mockReset()
    queryRaw
      .mockResolvedValueOnce([{ name: 'Chè Shan 100g', count: 4 }])
      .mockResolvedValueOnce([{ name: 'price', count: 3 }])
      .mockResolvedValueOnce([{ sessions: 37, complaints: 3 }])
      .mockResolvedValueOnce([{ request: 'gọi 0912345678 hoặc a@b.vn' }, { request: '  ' }, { request: 'x'.repeat(200) }])
    const out = await demandSignals('TC', new Date('2026-10-01T00:00:00Z'), new Date('2027-01-01T00:00:00Z'))
    expect(out).toEqual({
      sessions: 37,
      complaints: 3,
      top_products: [{ name: 'Chè Shan 100g', count: 4 }],
      top_intents: [{ intent: 'price', count: 3 }],
      requests_vi: ['gọi *** hoặc ***', 'x'.repeat(120)],
    })
    expect(maskCustomerText('gọi 0912 345 678, mã 12345 ok')).toBe('gọi ***, mã 12345 ok')
    const sql = queryRaw.mock.calls.map(sqlOf).map((s) => s.text).join(' ')
    expect(sql).toContain("handoff_reason = 'complaint'")
    expect(sql).not.toContain('external_user_id')
  })
})
