/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { PostgresCareReplyWriter } from '@/infrastructure/db/care/PostgresCareReplyWriter'

const queryRaw = jest.fn()
const executeRaw = jest.fn()
jest.mock('@/infrastructure/db/prisma.client', () => ({
  prisma: { $transaction: (fn: (tx: unknown) => unknown) => fn({ $executeRaw: (...a: unknown[]) => executeRaw(...a), $queryRaw: (...a: unknown[]) => queryRaw(...a) }) },
}))

function sqlOf(call: unknown[]): { text: string; values: unknown[] } {
  const strings = call[0] as string[]
  const values = call.slice(1)
  return { text: strings.reduce((acc, part, i) => acc + part + (i < values.length ? '?' : ''), '').replace(/\s+/g, ' '), values }
}
const statements = () => [...executeRaw.mock.calls, ...queryRaw.mock.calls].map(sqlOf)
const lockRow = (over: Record<string, unknown> = {}) => ({ status: 'handed_off', channel: 'telegram', external_user_id: '555', turn_count: 4, assigned_to: 'u1', htx_name: 'HTX Thử', ...over })
const SECRET = 'Số điện thoại 0912345678'
const writer = new PostgresCareReplyWriter()
const input = { htxCode: 'TC', sessionId: 's-1', staffId: 'u1', text: SECRET }

beforeEach(() => {
  jest.clearAllMocks()
  executeRaw.mockResolvedValue(1)
  queryRaw.mockResolvedValue([lockRow()])
})

describe('sendStaff', () => {
  it('locks only a sales/cs session of this cooperative', async () => {
    await writer.sendStaff(input)
    const lock = sqlOf(queryRaw.mock.calls[0])
    expect(lock.text).toContain("htx_code = ? AND workflow_kind IN ('sales', 'cs')")
    expect(lock.text).toContain('FOR UPDATE')
    expect(lock.values).toEqual(['s-1', 'TC'])
  })

  it('writes the staff turn, the outbox row of the session own chat and an audit row without the text, as the staff user', async () => {
    expect(await writer.sendStaff(input)).toBe('sent')
    const all = statements()
    const actor = all.find((s) => s.text.includes("set_config('dxos.actor'"))!
    expect(actor.values).toEqual(['user:u1'])
    const message = all.find((s) => s.text.includes('INSERT INTO platform.chat_messages'))!
    expect(message.text).toContain('VALUES (?::uuid, ?, ?, ?, ?, ?::jsonb)')
    expect(message.values).toEqual(['s-1', 'TC', 5, 'staff', SECRET, null])
    const outbox = all.find((s) => s.text.includes('INSERT INTO platform.telegram_outbox'))!
    expect(outbox.text).toContain("'send', ?, 'reply'")
    expect(outbox.values).toEqual(['TC', '555', `[HTX Thử] ${SECRET}`]) // the customer sees who is speaking; the stored turn is what staff wrote
    const audit = all.find((s) => s.text.includes('audit.record_event'))!
    expect(audit.text).toContain("'care.session.staff_message'")
    expect(JSON.stringify(audit.values)).not.toContain('0912345678')
    expect(JSON.parse(audit.values[1] as string)).toEqual({ actor: 'u1', session_id: 's-1' })
  })

  it('moves the customer to this cooperative: entered_at of the session is set, so the next message is routed here', async () => {
    await writer.sendStaff(input)
    const update = statements().find((s) => s.text.includes('UPDATE platform.chat_sessions SET turn_count'))!
    expect(update.text).toContain('entered_at = now()')
  })

  it('a Zalo session goes to zalo_cs_outbox kind chat and never to Telegram', async () => {
    queryRaw.mockResolvedValue([lockRow({ channel: 'zalo', external_user_id: 'z-9' })])
    await writer.sendStaff(input)
    const all = statements()
    expect(all.some((s) => s.text.includes('platform.telegram_outbox'))).toBe(false)
    const outbox = all.find((s) => s.text.includes('INSERT INTO platform.zalo_cs_outbox'))!
    expect(outbox.text).toContain("'chat'")
    expect(outbox.values).toEqual(['TC', 'z-9', `[HTX Thử] ${SECRET}`])
  })

  it.each([
    ['open', 'u1', 'not_handed_off'],
    ['closed', 'u1', 'not_handed_off'],
    ['handed_off', 'u2', 'not_yours'],
    ['handed_off', null, 'not_yours'],
  ])('a %s session assigned to %s answers %s and writes nothing', async (status, assigned, expected) => {
    queryRaw.mockResolvedValue([lockRow({ status, assigned_to: assigned })])
    expect(await writer.sendStaff(input)).toBe(expected)
    expect(statements().some((s) => /INSERT INTO|record_event/.test(s.text))).toBe(false)
  })

  it('an unknown session (or one of another cooperative or kind) is not found', async () => {
    queryRaw.mockResolvedValue([])
    expect(await writer.sendStaff(input)).toBe('not_found')
  })
})

describe('the AI send', () => {
  it('parts of one reply are queued in order: each outbox row gets a later next_attempt_at', async () => {
    queryRaw.mockResolvedValue([lockRow({ status: 'open' })])
    await writer.send({ htxCode: 'TC', sessionId: 's-1', parts: [{ text: 'a', intent: 'other' }, { text: 'b', intent: 'other' }] })
    const outbox = statements().filter((s) => s.text.includes('INSERT INTO platform.telegram_outbox'))
    expect(outbox).toHaveLength(2)
    for (const o of outbox) expect(o.text).toContain('next_attempt_at')
    expect(outbox[0].text).toContain('clock_timestamp()')
  })

  it('writes only into an open session', async () => {
    queryRaw.mockResolvedValue([lockRow()])
    expect(await writer.send({ htxCode: 'TC', sessionId: 's-1', parts: [{ text: 'Chào', intent: 'other' }] })).toBe('not_open')
    expect(statements().some((s) => s.text.includes('INSERT INTO platform.chat_messages'))).toBe(false)
  })
})

describe('transitions: one transaction with the audit row, as the staff user', () => {
  const officer = { id: 'u2', role: 'officer' as const }
  const manager = { id: 'm1', role: 'manager' as const }

  it('takeover updates, emits the handoff event and audits with no text', async () => {
    queryRaw.mockResolvedValue([lockRow({ status: 'open', assigned_to: null })])
    expect(await writer.takeOver('TC', 's-1', officer)).toBe('ok')
    const all = statements()
    expect(all.find((s) => s.text.includes("set_config('dxos.actor'"))!.values).toEqual(['user:u2'])
    expect(all.some((s) => s.text.includes("status = 'handed_off', assigned_to = ?"))).toBe(true)
    expect(JSON.stringify(all.map((s) => s.values))).toContain('chat.session.handed_off')
    // The payload names who clicked, so the handoff notice does not go to that person.
    expect(JSON.stringify(all.map((s) => s.values))).toMatch(/assigned_to\\":\\"u2\\",\\"actor\\":\\"u2/)
    expect(JSON.stringify(all.map((s) => s.values))).toContain('staff_takeover')
    expect(all.some((s) => s.text.includes('handoff_reason = ?'))).toBe(true)
    const audit = all.find((s) => s.text.includes('audit.record_event'))!
    expect(audit.values[0]).toBe('care.session.takeover')
    expect(JSON.parse(audit.values[2] as string)).toEqual({ actor: 'u2', session_id: 's-1' })
  })

  it('takeover of an automatic handoff keeps its reason, in the row and in the event', async () => {
    queryRaw.mockResolvedValue([lockRow({ status: 'handed_off', assigned_to: null, handoff_reason: 'complaint' })])
    expect(await writer.takeOver('TC', 's-1', officer)).toBe('ok')
    const text = JSON.stringify(statements().map((s) => s.values))
    expect(text).toContain('complaint')
    expect(text).not.toContain('staff_takeover')
  })

  it('takeover of a session held by another: manager reassigns, officer is refused with no audit', async () => {
    queryRaw.mockResolvedValue([lockRow({ assigned_to: 'u1' })])
    expect(await writer.takeOver('TC', 's-1', officer)).toBe('conflict')
    expect(statements().some((s) => s.text.includes('record_event'))).toBe(false)
    expect(await writer.takeOver('TC', 's-1', manager)).toBe('ok')
  })

  it('release and close: the assignee or the manager, else not_yours with no audit', async () => {
    queryRaw.mockResolvedValue([lockRow({ assigned_to: 'u1' })])
    expect(await writer.release('TC', 's-1', officer)).toBe('not_yours')
    expect(await writer.close('TC', 's-1', officer)).toBe('not_yours')
    expect(statements().some((s) => s.text.includes('record_event'))).toBe(false)
    expect(await writer.release('TC', 's-1', manager)).toBe('ok')
    expect(statements().some((s) => s.text.includes('handoff_reason = NULL'))).toBe(true)
    expect(await writer.close('TC', 's-1', { id: 'u1', role: 'officer' })).toBe('ok')
    const actions = statements().filter((s) => s.text.includes('record_event')).map((s) => s.values[0])
    expect(actions).toEqual(['care.session.release', 'care.session.close'])
  })

  it('release refuses when the customer already has another open session (no audit)', async () => {
    queryRaw.mockResolvedValue([lockRow()])
    executeRaw.mockImplementation(async (strings: string[]) => (strings.join('').includes("SET status = 'open'") ? 0 : 1))
    expect(await writer.release('TC', 's-1', manager)).toBe('conflict')
    expect(statements().some((s) => s.text.includes('record_event'))).toBe(false)
  })

  it('every transition is not_found for a session of another cooperative or kind', async () => {
    queryRaw.mockResolvedValue([])
    for (const run of [writer.takeOver, writer.release, writer.close]) expect(await run.call(writer, 'OTHER', 's-1', manager)).toBe('not_found')
  })
})
