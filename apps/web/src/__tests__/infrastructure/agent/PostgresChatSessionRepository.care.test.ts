/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { PostgresChatSessionRepository } from '@/infrastructure/db/agent/PostgresChatSessionRepository'

const queryRaw = jest.fn()
const executeRaw = jest.fn()
const transaction = jest.fn()

jest.mock('@/infrastructure/db/prisma.client', () => ({
  prisma: {
    $queryRaw: (...args: unknown[]) => queryRaw(...args),
    $executeRaw: (...args: unknown[]) => executeRaw(...args),
    $transaction: (fn: (tx: unknown) => unknown) => transaction(fn),
  },
}))

/** The SQL text of one tagged-template call, with ? where a parameter goes, and its parameters. */
function sqlOf(call: unknown[]): { text: string; values: unknown[] } {
  const strings = call[0] as string[]
  const all = call.slice(1)
  // A fragment (Prisma.raw) is part of the text, not a parameter.
  const isFragment = (v: unknown): v is { strings: string[] } => typeof v === 'object' && v !== null && Array.isArray((v as { strings?: unknown }).strings)
  const values = all.filter((v) => !isFragment(v))
  const text = strings.reduce((acc, part, i) => acc + part + (i < all.length ? (isFragment(all[i]) ? (all[i] as { strings: string[] }).strings.join('') : '?') : ''), '')
  return { text: text.replace(/\s+/g, ' '), values }
}
// The payload travels as a JSON string inside the parameters; strip the escaping so a plain substring check reads it.
const flat = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? Number(x) : x)).replace(/\\/g, '')

const sessionRow = {
  id: 's-1', htx_code: 'TC', channel: 'telegram', external_user_id: '42', linked_user_id: null, workflow_kind: 'sales',
  status: 'handed_off', active_flow: null, active_step: null, collected_slots: {}, summary: '', summarized_turn: 0, turn_count: 3,
  last_message_at: new Date('2026-12-02T10:00:00Z'), created_at: new Date('2026-12-02T09:00:00Z'), updated_at: new Date('2026-12-02T10:00:00Z'),
  assigned_to: 'u-9', handed_off_at: new Date('2026-12-02T10:00:00Z'), handoff_reason: 'staff_takeover', summary_parts: null, last_customer_at: null, idle_notified_at: null,
}
const repo = new PostgresChatSessionRepository()

beforeEach(() => {
  jest.clearAllMocks()
  transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn({ $executeRaw: executeRaw, $queryRaw: queryRaw }))
})

describe('customer care: listing and reading', () => {
  it('lists only sales/cs sessions of the cooperative with the filters, paged, newest first', async () => {
    queryRaw.mockResolvedValueOnce([{ ...sessionRow, last_role: 'user', last_content: 'giá bao nhiêu?' }]).mockResolvedValueOnce([{ n: BigInt(7) }])
    const out = await repo.listCareSessions('TC', { workflowKind: 'sales', status: 'handed_off' }, { limit: 20, offset: 40 })
    const list = sqlOf(queryRaw.mock.calls[0])
    expect(list.text).toContain("workflow_kind IN ('sales', 'cs')")
    expect(list.text).toContain('htx_code = ?')
    expect(list.text).toContain('ORDER BY last_message_at DESC')
    expect(list.values).toEqual(expect.arrayContaining(['TC', 'sales', 'handed_off', 20, 40]))
    expect(out.total).toBe(7)
    expect(out.items[0]).toMatchObject({ id: 's-1', assignedTo: 'u-9', lastMessage: { role: 'user', content: 'giá bao nhiêu?' } })
  })

  it('caps the page size and never reads another cooperative', async () => {
    queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ n: BigInt(0) }])
    await repo.listCareSessions('TC', {}, { limit: 9999, offset: -5 })
    expect(sqlOf(queryRaw.mock.calls[0]).values).toEqual(expect.arrayContaining([100, 0]))
  })

  it('reads one session with its messages, both scoped by the cooperative', async () => {
    queryRaw.mockResolvedValueOnce([sessionRow]).mockResolvedValueOnce([
      { id: BigInt(1), session_id: 's-1', htx_code: 'TC', turn_index: 1, role: 'user', content: 'chào', intent: null, created_at: new Date() },
    ])
    const found = await repo.getCareSession('TC', 's-1')
    expect(found?.messages).toHaveLength(1)
    for (const call of queryRaw.mock.calls) {
      expect(sqlOf(call).text).toContain('htx_code = ?')
      expect(sqlOf(call).values).toContain('TC')
    }
    queryRaw.mockResolvedValueOnce([])
    expect(await repo.getCareSession('OTHER', 's-1')).toBeNull()
  })
})

describe('customer care: transitions are guarded in SQL', () => {
  it('hand-off by a person works from open or an unassigned handed_off, and emits an event with ids only', async () => {
    queryRaw.mockResolvedValueOnce([sessionRow]).mockResolvedValueOnce([{ id: BigInt(1) }])
    const out = await repo.handOff('TC', 's-1', 'u-9', 'staff_takeover')
    expect(out?.assignedTo).toBe('u-9')
    const update = sqlOf(queryRaw.mock.calls[0])
    expect(update.text).toContain("status = 'handed_off'")
    expect(update.text).toContain("workflow_kind IN ('sales', 'cs')")
    expect(update.text).toMatch(/status = 'open' OR \(status = 'handed_off' AND assigned_to IS NULL AND \?::text IS NOT NULL\)/)
    expect(update.text).toContain("handoff_reason = CASE WHEN status = 'open' THEN ? ELSE handoff_reason END")
    expect(update.values).toEqual(expect.arrayContaining(['s-1', 'TC', 'u-9', 'staff_takeover']))
    const emit = sqlOf(queryRaw.mock.calls[1])
    expect(emit.text).toContain('core.emit_event')
    expect(emit.values[0]).toBe('chat.session.handed_off')
    const payloads = flat(emit.values)
    expect(payloads).toContain('"session_id":"s-1"')
    expect(payloads).toContain('assigned_to')
    expect(payloads).toContain('"reason":"staff_takeover"')
    expect(payloads).not.toMatch(/content|text|name|summary/)
  })

  it('a refused hand-off writes no event', async () => {
    queryRaw.mockResolvedValueOnce([])
    expect(await repo.handOff('TC', 's-1', 'u-9', 'staff_takeover')).toBeNull()
    expect(queryRaw).toHaveBeenCalledTimes(1)
  })

  it('release only from handed_off and never beside another open session of the customer', async () => {
    queryRaw.mockResolvedValueOnce([{ ...sessionRow, status: 'open', assigned_to: null }])
    expect((await repo.release('TC', 's-1'))?.status).toBe('open')
    const { text } = sqlOf(queryRaw.mock.calls[0])
    expect(text).toContain("s.status = 'handed_off'")
    expect(text).toContain('handoff_reason = NULL')
    expect(text).toContain('NOT EXISTS')
    expect(text).toContain("o.status = 'open'")
  })

  it('close only from open or handed_off', async () => {
    queryRaw.mockResolvedValueOnce([{ ...sessionRow, status: 'closed' }])
    await repo.closeCareSession('TC', 's-1')
    expect(sqlOf(queryRaw.mock.calls[0]).text).toContain("status IN ('open', 'handed_off')")
  })
})

describe('customer care: messages and events', () => {
  const locked = (over: object = {}) => ({ turn_count: 2, active_flow: null, active_step: null, collected_slots: {}, channel: 'telegram', workflow_kind: 'sales', status: 'open', ...over })
  const inserted = { id: BigInt(5), session_id: 's-1', htx_code: 'TC', turn_index: 3, role: 'user', content: 'giá 10k nhé', intent: null, created_at: new Date() }

  it('a customer message in a sales session sets last_customer_at, clears idle_notified_at and emits an id-only event', async () => {
    queryRaw.mockResolvedValueOnce([locked()]).mockResolvedValueOnce([inserted]).mockResolvedValueOnce([{ id: BigInt(1) }])
    await repo.appendMessage({ htxCode: 'TC', sessionId: 's-1', role: 'user', content: 'giá 10k nhé', intent: { intent: 'price' } })
    const update = sqlOf(executeRaw.mock.calls[0])
    expect(update.text).toContain('last_customer_at = CASE WHEN ?::boolean THEN now() ELSE last_customer_at END')
    expect(update.text).toContain('idle_notified_at = CASE WHEN ?::boolean THEN NULL ELSE idle_notified_at END')
    expect(update.text).toContain('entered_at = CASE WHEN ?::boolean THEN now() ELSE entered_at END')
    expect(update.values.filter((v) => typeof v === 'boolean')).toEqual([true, true, true])
    const emit = sqlOf(queryRaw.mock.calls[2])
    expect(emit.values[0]).toBe('chat.customer.message')
    const payloads = flat(emit.values)
    expect(payloads).toContain('"channel":"telegram"')
    expect(payloads).toContain('"intent":"price"')
    expect(payloads).not.toContain('giá 10k')
  })

  it('an intake message, an assistant reply or a staff reply emits nothing and leaves the idle fields alone', async () => {
    for (const [role, kind] of [['user', 'intake'], ['assistant', 'sales'], ['staff', 'sales']] as const) {
      queryRaw.mockReset(); executeRaw.mockReset()
      queryRaw.mockResolvedValueOnce([locked({ workflow_kind: kind, status: role === 'staff' ? 'handed_off' : 'open' })]).mockResolvedValueOnce([{ ...inserted, role }])
      await repo.appendMessage({ htxCode: 'TC', sessionId: 's-1', role, content: 'x' })
      expect(queryRaw).toHaveBeenCalledTimes(2)
      expect(sqlOf(executeRaw.mock.calls[0]).values.filter((v) => typeof v === 'boolean')).toEqual([false, false, false])
    }
  })

  it('refuses a write when the session is not in the required status', async () => {
    queryRaw.mockResolvedValueOnce([locked({ status: 'handed_off' })])
    await expect(repo.appendMessage({ htxCode: 'TC', sessionId: 's-1', role: 'assistant', content: 'x', requireStatus: 'open' })).rejects.toMatchObject({ code: 'chat_session_status' })
    expect(executeRaw).not.toHaveBeenCalled()
  })
})

describe('customer care: the idle scan', () => {
  it('marks only unanswered, un-notified sessions waiting since the cut-off, and emits one id-only event each', async () => {
    const cutoff = new Date('2026-12-02T06:00:00Z')
    queryRaw.mockResolvedValueOnce([{ id: 's-1', channel: 'telegram' }, { id: 's-2', channel: 'zalo' }]).mockResolvedValueOnce([{ id: BigInt(1) }, { id: BigInt(2) }])
    expect(await repo.notifyIdleSessions('TC', cutoff)).toBe(2)
    const scan = sqlOf(queryRaw.mock.calls[0])
    expect(scan.text).toContain('SET idle_notified_at = now()')
    expect(scan.text).toContain('idle_notified_at IS NULL')
    expect(scan.text).toContain("status IN ('open', 'handed_off')")
    expect(scan.text).toContain('last_customer_at <= ?')
    expect(scan.text).toContain("m.role IN ('assistant', 'staff') AND m.created_at > s.last_customer_at")
    expect(scan.values).toEqual(['TC', cutoff])
    const emit = sqlOf(queryRaw.mock.calls[1])
    expect(emit.values[0]).toBe('chat.session.idle')
    expect(flat(emit.values)).not.toMatch(/content|text|name/)
  })

  it('writes no event when nothing is waiting', async () => {
    queryRaw.mockResolvedValueOnce([])
    expect(await repo.notifyIdleSessions('TC', new Date())).toBe(0)
    expect(queryRaw).toHaveBeenCalledTimes(1)
  })
})

describe('customer entry: one live care session per customer and cooperative', () => {
  it('a sales session resumes the live one (open or handed_off) before it inserts, so a handed-off customer gets no second open session', async () => {
    queryRaw.mockResolvedValueOnce([sessionRow])
    const out = await repo.getOrCreateOpen({ htxCode: 'TC', channel: 'telegram', externalUserId: '42', workflowKind: 'sales' })
    expect(out).toMatchObject({ id: 's-1', status: 'handed_off' })
    expect(queryRaw).toHaveBeenCalledTimes(1)
    const resume = sqlOf(queryRaw.mock.calls[0])
    expect(resume.text).toContain("status IN ('open', 'handed_off')")
    expect(resume.text).toContain('UPDATE platform.chat_sessions')
    // The outer UPDATE re-checks the status: a session closed after the sub-select must not come back as live.
    expect(resume.text).toMatch(/WHERE status IN \('open', 'handed_off'\) AND id = \(/)
    expect(resume.values).toEqual(expect.arrayContaining(['TC', 'telegram', '42', 'sales']))
  })

  it('inserts a new session (entered now) only when there is no live one', async () => {
    queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...sessionRow, status: 'open' }])
    await repo.getOrCreateOpen({ htxCode: 'TC', channel: 'telegram', externalUserId: '42', workflowKind: 'sales' })
    const insert = sqlOf(queryRaw.mock.calls[1]).text
    expect(insert).toContain('INSERT INTO platform.chat_sessions')
    // The care insert relies on the live-session unique index: a concurrent first message resumes the live row.
    expect(insert).toContain("ON CONFLICT (htx_code, channel, external_user_id, workflow_kind) WHERE workflow_kind IN ('sales', 'cs') AND status IN ('open', 'handed_off')")
    expect(insert).toContain('DO UPDATE SET')
  })

  it('an intake session never takes the resume path', async () => {
    queryRaw.mockResolvedValueOnce([{ ...sessionRow, workflow_kind: 'intake', status: 'open' }])
    await repo.getOrCreateOpen({ htxCode: 'TC', channel: 'telegram', externalUserId: '42' })
    expect(queryRaw).toHaveBeenCalledTimes(1)
    expect(sqlOf(queryRaw.mock.calls[0]).text).toContain('INSERT INTO platform.chat_sessions')
  })

  it('finds the customer\'s live session across cooperatives, last entered first', async () => {
    queryRaw.mockResolvedValueOnce([sessionRow])
    expect(await repo.findLiveCareSession('telegram', '42')).toMatchObject({ id: 's-1' })
    const q = sqlOf(queryRaw.mock.calls[0])
    expect(q.text).toContain("workflow_kind IN ('sales', 'cs')")
    expect(q.text).toContain("status IN ('open', 'handed_off')")
    expect(q.text).toContain('ORDER BY entered_at DESC NULLS LAST')
    expect(q.text).not.toContain('htx_code =')
    queryRaw.mockResolvedValueOnce([])
    expect(await repo.findLiveCareSession('zalo', '9')).toBeNull()
  })

  it('finds the last care session of any status, and marks one entered only within its own cooperative', async () => {
    queryRaw.mockResolvedValueOnce([sessionRow])
    expect(await repo.findLastCareSession('telegram', '42')).toMatchObject({ id: 's-1' })
    const q = sqlOf(queryRaw.mock.calls[0])
    expect(q.text).toContain("workflow_kind IN ('sales', 'cs')")
    expect(q.text).not.toContain('status IN')
    executeRaw.mockResolvedValue(1)
    await repo.markEntered('TC', 's-1')
    const u = sqlOf(executeRaw.mock.calls[0])
    expect(u.text).toContain('SET entered_at = now()')
    expect(u.text).toContain('htx_code =')
  })

  it('closes only this cooperative\'s handed_off care sessions that are silent since the cutoff', async () => {
    queryRaw.mockResolvedValueOnce([{ id: 'a' }, { id: 'b' }])
    const cutoff = new Date('2026-11-25T00:00:00Z')
    expect(await repo.closeStaleHandedOff('TC', cutoff)).toBe(2)
    const q = sqlOf(queryRaw.mock.calls[0])
    expect(q.text).toContain("status = 'handed_off'")
    expect(q.text).toContain("workflow_kind IN ('sales', 'cs')")
    expect(q.text).toContain('GREATEST(last_message_at, COALESCE(handed_off_at, last_message_at)) <=')
    expect(q.values).toEqual(['TC', cutoff])
  })
})

describe('customer care: opt-out', () => {
  it('flags every care session of that customer in that cooperative and closes the live ones', async () => {
    transaction.mockImplementationOnce((fn: (tx: unknown) => unknown) => fn({ $queryRaw: queryRaw, $executeRaw: executeRaw }))
    queryRaw.mockResolvedValueOnce([{ id: 's-1' }, { id: 's-2' }])
    expect(await repo.optOutCustomer('TC', 'telegram', '42')).toBe(2)
    const { text, values } = sqlOf(queryRaw.mock.calls[0])
    expect(sqlOf(executeRaw.mock.calls[0]).text).toContain("closed_reason = 'source_closed'")
    expect(text).toContain('care_opt_out = true')
    expect(text).toContain("status = CASE WHEN status IN ('open', 'handed_off') THEN 'closed' ELSE status END")
    expect(text).toContain("workflow_kind IN ('sales', 'cs')")
    expect(values).toEqual(['TC', 'telegram', '42'])
  })
})

describe('customer care: summaries', () => {
  it('stores the four parts with the text, and leaves the stored parts alone when none are given', async () => {
    queryRaw.mockResolvedValue([{ id: 's-1' }])
    const parts = { chu_de: 'a', yeu_cau: 'b', trang_thai: 'c', viec_can_lam: 'd' }
    await repo.saveSummary('TC', 's-1', 'text', 9, parts)
    await repo.saveSummary('TC', 's-1', 'text', 10)
    const withParts = sqlOf(queryRaw.mock.calls[0])
    expect(withParts.text).toContain('summary_parts = COALESCE(?::jsonb, summary_parts)')
    expect(flat(withParts.values)).toContain('"chu_de":"a"')
    expect(sqlOf(queryRaw.mock.calls[1]).values).toContain(null)
  })

  it('picks handed-off customer sessions for a summary as well as open ones, after 3 new turns instead of 8', async () => {
    queryRaw.mockResolvedValueOnce([])
    await repo.listUnsummarized('TC', 8, 5, 20)
    const picked = sqlOf(queryRaw.mock.calls[0])
    expect(picked.text).toContain("status = 'open' OR (status = 'handed_off' AND workflow_kind IN ('sales', 'cs'))")
    expect(picked.text).toContain("CASE WHEN workflow_kind IN ('sales', 'cs') THEN LEAST(?::int, 3) ELSE ?::int END")
  })
})

describe('customer care: every query is scoped by the cooperative', () => {
  it.each([
    ['listCareSessions', () => repo.listCareSessions('TC', {}, { limit: 5, offset: 0 })],
    ['getCareSession', () => repo.getCareSession('TC', 's-1')],
    ['handOff', () => repo.handOff('TC', 's-1', 'u1', 'staff_takeover')],
    ['release', () => repo.release('TC', 's-1')],
    ['closeCareSession', () => repo.closeCareSession('TC', 's-1')],
    ['closeStaleHandedOff', () => repo.closeStaleHandedOff('TC', new Date())],
    ['listUnsummarized', () => repo.listUnsummarized('TC', 8, 5, 20)],
    ['saveSummary', () => repo.saveSummary('TC', 's-1', 't', 3)],
  ])('%s filters on htx_code with the caller value', async (_name, run) => {
    queryRaw.mockResolvedValue([])
    executeRaw.mockResolvedValue(0)
    await run()
    const sqls = [...queryRaw.mock.calls, ...executeRaw.mock.calls].map(sqlOf)
    expect(sqls.length).toBeGreaterThan(0)
    for (const q of sqls.filter((x) => /UPDATE|FROM platform\.chat_sessions/.test(x.text))) {
      expect(q.text).toMatch(/htx_code = \?/)
      expect(q.values).toContain('TC')
    }
  })
})
