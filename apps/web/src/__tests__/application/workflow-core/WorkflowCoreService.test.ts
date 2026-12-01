/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { WorkflowCoreService } from '@/application/workflow-core/WorkflowCoreService'
import { FEEDBACK_ASKED_OP, WORKFLOW_CORE_OPS } from '@/domain/workflow-core/ops'
import { digestLine } from '@/infrastructure/db/workflow-core/PostgresWorkflowCoreStore'
import type { CareSessionFacts, DayDigest, DemandSignals, OutboxEventFacts, WorkflowCoreStore, WorkflowRunKey } from '@/domain/workflow-core/ops'
import type { AppNotification, AppNotifyResult } from '@/domain/apps/ports/AppNotifier'

jest.mock('@/infrastructure/db/prisma.client', () => ({ prisma: {} }))
jest.mock('@/lib/logger', () => ({ logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn() } }))

const NOW = new Date('2026-12-02T10:00:00Z') // 17:00 in Vietnam
const DAY = '2026-12-02'
const SESSION = '11111111-1111-4111-8111-111111111111'
const manifest = {
  name: 'Cửa hàng chè',
  workflows: [
    { name: 'care-idle', on: 'chat.session.idle', ops: ['care.nudge_staff'] },
    { name: 'care-handoff', on: 'chat.session.handed_off', ops: ['care.handoff_notify'] },
    { name: 'care-delivered-feedback', on: 'app.tea-shop.order.delivered', ops: ['care.feedback_request'] },
    { name: 'care-daily-digest', ops: ['care.daily_digest'] },
  ],
}
const ctx = { appId: 'tea-shop', manifest, htxCode: 'TC', htxProfileId: 'htx-tc' }

class FakeStore implements WorkflowCoreStore {
  runs = new Set<string>()
  sessions = new Map<string, CareSessionFacts>()
  events = new Map<number, OutboxEventFacts>()
  optedOut = new Set<string>()
  roles = new Map<string, string[]>()
  digest: DayDigest = { sessions: 0, waiting: 0, lines: [] }
  demand: DemandSignals = { products: [], intents: [] }
  private k = (key: WorkflowRunKey) => [key.op, key.htxCode, key.subject, key.day].join('|')
  async claim(key: WorkflowRunKey) {
    if (this.runs.has(this.k(key))) return false
    this.runs.add(this.k(key))
    return true
  }
  async release(key: WorkflowRunKey) {
    this.runs.delete(this.k(key))
  }
  careOff = false
  async careHtxCodes() {
    return this.careOff ? [] : ['TC']
  }
  async htxName() {
    return 'HTX Thử'
  }
  async careSession(htxCode: string, id: string) {
    const found = this.sessions.get(id)
    return found && htxCode === 'TC' ? found : null
  }
  async findEvent(id: number) {
    return this.events.get(id) ?? null
  }
  async customerOptedOut(_htx: string, channel: string, external: string) {
    return this.optedOut.has(`${channel}:${external}`)
  }
  async wasAsked(_htx: string, id: string) {
    return Array.from(this.runs).some((r) => r.startsWith(`${FEEDBACK_ASKED_OP}|TC|${id}|`))
  }
  async memberRoles(_htx: string, userId: string) {
    return this.roles.get(userId) ?? []
  }
  async dayDigest() {
    return this.digest
  }
  async demandSignals() {
    return this.demand
  }
}

function setup(session: Partial<CareSessionFacts> | null = {}) {
  const store = new FakeStore()
  if (session) store.sessions.set(SESSION, { id: SESSION, status: 'open', channel: 'telegram', externalUserId: '555', assignedTo: null, lastMessageAt: new Date('2026-11-30T10:00:00Z'), lastRole: 'user', ...session })
  const sent: AppNotification[] = []
  let result: AppNotifyResult = { limited: false, queued: { in_app: 1, telegram: 0 } }
  const notifier = { send: jest.fn(async (_c: unknown, n: AppNotification, _budget?: unknown) => { sent.push(n); return result }) }
  const sessions = { recordAssistantTurn: jest.fn(async (..._args: unknown[]) => undefined), markEntered: jest.fn(async (..._args: unknown[]) => undefined) }
  const telegram = { enqueue: jest.fn(async (..._args: unknown[]) => undefined) }
  const service = new WorkflowCoreService({ store, notifier, sessions, telegram, now: () => NOW })
  // The events the outbox holds: 1 idle, 2 handed off, 3 delivered (of order-1), 4 delivered of another cooperative.
  store.events.set(1, { topic: 'chat.session.idle', htxCode: 'TC', subject: SESSION, payload: { session_id: SESSION } })
  store.events.set(2, { topic: 'chat.session.handed_off', htxCode: 'TC', subject: SESSION, payload: { session_id: SESSION } })
  store.events.set(3, { topic: 'app.tea-shop.order.delivered', htxCode: 'TC', subject: 'order-1', payload: { session_id: SESSION } })
  store.events.set(5, { topic: 'app.tea-shop.order.delivered', htxCode: 'TC', subject: 'order-2', payload: { session_id: SESSION } })
  store.events.set(4, { topic: 'app.tea-shop.order.delivered', htxCode: 'XX', subject: 'order-9', payload: { session_id: SESSION } })
  return { store, sent, notifier, sessions, telegram, service, limit: () => { result = { limited: true } } }
}

describe('care.nudge_staff', () => {
  it('notifies the officers and the manager, once a day for one session', async () => {
    const t = setup()
    expect(await t.service.run('care.nudge_staff', ctx, { eventId: 1 })).toEqual({ htxCode: 'TC', status: 'done' })
    // One notification per role: each role opens its own screen.
    expect(t.sent.map((n) => [n.audience, n.link])).toEqual([
      [{ roles: ['officer'] }, `/officer/conversations/${SESSION}`],
      [{ roles: ['manager'] }, `/manager/conversations/${SESSION}`],
    ])
    expect(t.sent[0].channels).toEqual(['in_app', 'telegram'])
    expect(await t.service.run('care.nudge_staff', ctx, { eventId: 1 })).toEqual({ htxCode: 'TC', status: 'duplicate' })
    expect(t.sent).toHaveLength(2)
  })
  it('skips a session that was answered since the idle event', async () => {
    const t = setup({ lastRole: 'staff' })
    expect(await t.service.run('care.nudge_staff', ctx, { eventId: 1 })).toMatchObject({ status: 'skipped', reason: 'already_answered' })
    expect(t.sent).toHaveLength(0)
  })
  it('is one run per event, so a retry after midnight does not notify twice', async () => {
    const t = setup()
    await t.service.run('care.nudge_staff', ctx, { eventId: 1 })
    const late = new WorkflowCoreService({ store: t.store, notifier: t.notifier, sessions: t.sessions, telegram: t.telegram, now: () => new Date('2026-12-03T18:00:00Z') })
    expect((await late.run('care.nudge_staff', ctx, { eventId: 1 })).status).toBe('duplicate')
    expect(t.sent).toHaveLength(2) // the officer's and the manager's, from the first run only
  })
  it.each([
    ['a session of another cooperative or one that does not exist', null],
    ['a closed session', { status: 'closed' as const }],
  ])('does nothing for %s', async (_name, session) => {
    const t = setup(session)
    expect(await t.service.run('care.nudge_staff', ctx, { eventId: 1 })).toMatchObject({ status: 'skipped' })
    expect(t.sent).toHaveLength(0)
  })
})

describe('a body that does not match the outbox', () => {
  it.each([
    ['no event id', {}],
    ['an event id that does not exist', { eventId: 99 }],
    ['an event of another cooperative', { eventId: 4 }],
    ['an event of another topic (handed off, for nudge)', { eventId: 2 }],
    ['a subject that is not the event\'s', { eventId: 1, subject: '22222222-2222-4222-8222-222222222222' }],
  ])('403 EVENT_NOT_FOUND and nothing runs for %s', async (_name, input) => {
    const t = setup()
    await expect(t.service.run('care.nudge_staff', ctx, input)).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND' })
    expect(t.sent).toHaveLength(0)
    expect(t.store.runs.size).toBe(0)
  })
  it('refuses an op whose workflow declared no topic matching the event (a prefix topic matches)', async () => {
    const t = setup()
    const prefixed = { ...ctx, manifest: { workflows: [{ name: 'x', on: 'chat.session.*', ops: ['care.nudge_staff'] }] } }
    expect((await t.service.run('care.nudge_staff', prefixed, { eventId: 1 })).status).toBe('done')
    const other = { ...ctx, manifest: { workflows: [{ name: 'x', on: 'chat.session.handed_off', ops: ['care.nudge_staff'] }] } }
    await expect(t.service.run('care.nudge_staff', other, { eventId: 1 })).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND' })
  })
})

describe('care.handoff_notify', () => {
  it('notifies the assignee only', async () => {
    const t = setup({ status: 'handed_off', assignedTo: 'user-7' })
    expect((await t.service.run('care.handoff_notify', ctx, { eventId: 2 })).status).toBe('done')
    expect(t.sent[0].audience).toEqual({ users: ['user-7'] })
  })
  it('links the assignee to the screen of their own role: manager if they hold it, else officer', async () => {
    const officer = setup({ status: 'handed_off', assignedTo: 'user-7' })
    officer.store.roles.set('user-7', ['officer'])
    await officer.service.run('care.handoff_notify', ctx, { eventId: 2 })
    expect(officer.sent[0].link).toBe(`/officer/conversations/${SESSION}`)
    const manager = setup({ status: 'handed_off', assignedTo: 'user-7' })
    manager.store.roles.set('user-7', ['officer', 'manager'])
    await manager.service.run('care.handoff_notify', ctx, { eventId: 2 })
    expect(manager.sent[0].link).toBe(`/manager/conversations/${SESSION}`)
  })
  it('does not notify the person who clicked the takeover, but does notify the one a manager reassigned it to', async () => {
    const t = setup({ status: 'handed_off', assignedTo: 'user-7' })
    t.store.events.set(8, { topic: 'chat.session.handed_off', htxCode: 'TC', subject: SESSION, payload: { session_id: SESSION, assigned_to: 'user-7', actor: 'user-7' } })
    t.store.events.set(9, { topic: 'chat.session.handed_off', htxCode: 'TC', subject: SESSION, payload: { session_id: SESSION, assigned_to: 'user-7', actor: 'manager-1' } })
    expect(await t.service.run('care.handoff_notify', ctx, { eventId: 8 })).toMatchObject({ status: 'skipped', reason: 'self_takeover' })
    expect(t.sent).toHaveLength(0)
    expect((await t.service.run('care.handoff_notify', ctx, { eventId: 9 })).status).toBe('done')
    expect(t.sent[0].audience).toEqual({ users: ['user-7'] })
  })
  it('notifies the officers when nobody took it', async () => {
    const t = setup({ status: 'handed_off', assignedTo: null })
    await t.service.run('care.handoff_notify', ctx, { eventId: 2 })
    expect(t.sent[0].audience).toEqual({ roles: ['officer'] })
    expect(t.sent[0].link).toBe(`/officer/conversations/${SESSION}`)
  })
  it('is idempotent for the same session and day', async () => {
    const t = setup({ status: 'handed_off' })
    await t.service.run('care.handoff_notify', ctx, { eventId: 2 })
    expect((await t.service.run('care.handoff_notify', ctx, { eventId: 2 })).status).toBe('duplicate')
    expect(t.sent).toHaveLength(1)
  })
})

describe('care off for the cooperative', () => {
  it.each([
    ['care.nudge_staff', { eventId: 1 }],
    ['care.handoff_notify', { eventId: 2 }],
    ['care.feedback_request', { eventId: 3, subject: 'order-1' }],
  ] as const)('%s skips with care_off, sends nothing and frees the run', async (op, input) => {
    const t = setup()
    t.store.careOff = true
    expect(await t.service.run(op, ctx, input)).toMatchObject({ status: 'skipped', reason: 'care_off' })
    expect(t.sent).toHaveLength(0)
    expect(t.telegram.enqueue).not.toHaveBeenCalled()
    expect(t.store.runs.size).toBe(0)
  })
})

describe('care.feedback_request', () => {
  const input = { eventId: 3, subject: 'order-1' }
  it('asks one fixed polite question in the telegram chat and records the session as asked', async () => {
    const t = setup()
    expect((await t.service.run('care.feedback_request', ctx, input)).status).toBe('done')
    expect(t.sessions.recordAssistantTurn).toHaveBeenCalledWith('TC', SESSION, expect.stringContaining('ý kiến'), null, 'open')
    expect(t.telegram.enqueue).toHaveBeenCalledWith([expect.objectContaining({ htxCode: 'TC', chatId: '555', op: 'send', purpose: 'reply', text: expect.stringMatching(/^\[HTX Thử\] Cảm ơn/) })])
    // The customer's next message goes to this cooperative.
    expect(t.sessions.markEntered).toHaveBeenCalledWith('TC', SESSION)
    expect(await t.store.wasAsked('TC', SESSION)).toBe(true)
  })
  it('does not ask the same session twice, even for another order', async () => {
    const t = setup()
    await t.service.run('care.feedback_request', ctx, input)
    expect(await t.service.run('care.feedback_request', ctx, { eventId: 5, subject: 'order-2' })).toMatchObject({ status: 'skipped', reason: 'already_asked' })
    expect(t.telegram.enqueue).toHaveBeenCalledTimes(1)
  })
  it('does nothing when the same order event arrives twice', async () => {
    const t = setup()
    await t.service.run('care.feedback_request', ctx, input)
    expect((await t.service.run('care.feedback_request', ctx, input)).status).toBe('duplicate')
    expect(t.telegram.enqueue).toHaveBeenCalledTimes(1)
  })
  it('skips a customer with no session in the last 30 days', async () => {
    const t = setup({ lastMessageAt: new Date('2026-10-30T10:00:00Z') })
    expect(await t.service.run('care.feedback_request', ctx, input)).toMatchObject({ status: 'skipped', reason: 'session_too_old' })
    expect(t.telegram.enqueue).not.toHaveBeenCalled()
  })
  it.each([['no session in the event', 6], ['a session that is not this cooperative\'s', 7]])('skips %s', async (_name, eventId) => {
    const t = setup()
    t.store.events.set(6, { topic: 'app.tea-shop.order.delivered', htxCode: 'TC', subject: 'o', payload: {} })
    t.store.events.set(7, { topic: 'app.tea-shop.order.delivered', htxCode: 'TC', subject: 'o', payload: { session_id: '22222222-2222-4222-8222-222222222222' } })
    expect((await t.service.run('care.feedback_request', ctx, { eventId })).status).toBe('skipped')
    expect(t.telegram.enqueue).not.toHaveBeenCalled()
  })
  it.each([['handed off to staff', 'handed_off' as const], ['closed', 'closed' as const]])('writes nothing into a session that is %s', async (_name, status) => {
    const t = setup({ status })
    expect(await t.service.run('care.feedback_request', ctx, input)).toMatchObject({ status: 'skipped', reason: 'session_not_open' })
    expect(t.telegram.enqueue).not.toHaveBeenCalled()
    expect(t.sessions.recordAssistantTurn).not.toHaveBeenCalled()
  })
  it('never asks a customer who opted out', async () => {
    const t = setup()
    t.store.optedOut.add('telegram:555')
    expect(await t.service.run('care.feedback_request', ctx, input)).toMatchObject({ status: 'skipped', reason: 'opted_out' })
    expect(t.telegram.enqueue).not.toHaveBeenCalled()
  })
  it('queues first and records the turn after, and a failing turn never makes a second send', async () => {
    const t = setup()
    const order: string[] = []
    t.telegram.enqueue.mockImplementation(async () => void order.push('enqueue'))
    t.sessions.recordAssistantTurn.mockImplementation(async () => {
      order.push('turn')
      throw new Error('session changed')
    })
    expect((await t.service.run('care.feedback_request', ctx, input)).status).toBe('done')
    expect(order).toEqual(['enqueue', 'turn'])
    expect(await t.store.wasAsked('TC', SESSION)).toBe(true)
    expect((await t.service.run('care.feedback_request', ctx, input)).status).toBe('duplicate')
    expect(t.telegram.enqueue).toHaveBeenCalledTimes(1)
  })
  it('sends nothing on a channel that cannot be reached yet, and leaves the session unasked', async () => {
    const t = setup({ channel: 'zalo' })
    expect(await t.service.run('care.feedback_request', ctx, input)).toMatchObject({ status: 'skipped', reason: 'channel_unsupported' })
    expect(await t.store.wasAsked('TC', SESSION)).toBe(false)
  })
  it('frees the order and the session when the delivery fails, so a retry can ask', async () => {
    const t = setup()
    t.telegram.enqueue.mockRejectedValueOnce(new Error('db down'))
    await expect(t.service.run('care.feedback_request', ctx, input)).rejects.toThrow('db down')
    expect(await t.store.wasAsked('TC', SESSION)).toBe(false)
    expect((await t.service.run('care.feedback_request', ctx, input)).status).toBe('done')
  })
})

describe('care.daily_digest', () => {
  it('tells the manager the counts and at most five lines', async () => {
    const t = setup()
    t.store.digest = { sessions: 7, waiting: 2, lines: ['a', 'b', 'c', 'd', 'e', 'f'] }
    expect((await t.service.run('care.daily_digest', ctx, {})).status).toBe('done')
    expect(t.sent[0].audience).toEqual({ roles: ['manager'] })
    expect(t.sent[0].body).toContain('7')
    expect(t.sent[0].body).toContain('2')
    expect(t.sent[0].body.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(5)
    expect(t.sent[0].body.length).toBeLessThanOrEqual(500)
  })
  it('drops a digest line that fails the reply allowlist (a digit, a phone, a link) before it reaches the manager', async () => {
    const t = setup()
    t.store.digest = { sessions: 3, waiting: 0, lines: ['hỏi về chè shan', 'khách Lan gọi 0912345678', 'xem evil.com', 'giá 120k ạ', 'cần thêm quà tặng'] }
    await t.service.run('care.daily_digest', ctx, {})
    expect(t.sent[0].body.split('\n').filter((l) => l.startsWith('- '))).toEqual(['- hỏi về chè shan', '- cần thêm quà tặng'])
  })
  it('runs once a day and says nothing on a quiet day', async () => {
    const t = setup()
    expect(await t.service.run('care.daily_digest', ctx, {})).toMatchObject({ status: 'skipped', reason: 'nothing_to_report' })
    t.store.digest = { sessions: 1, waiting: 0, lines: [] }
    await t.service.run('care.daily_digest', ctx, {})
    expect((await t.service.run('care.daily_digest', ctx, {})).status).toBe('duplicate')
    expect(t.sent).toHaveLength(1)
  })
})

describe('care.demand_signals', () => {
  it('names the products and intents asked about most', async () => {
    const t = setup()
    t.store.demand = { products: [{ name: 'chè shan tuyết', count: 4 }], intents: [{ name: 'price', count: 9 }, { name: 'complaint', count: 2 }, { name: 'weird', count: 1 }] }
    expect((await t.service.run('care.demand_signals', ctx, {})).status).toBe('done')
    expect(t.sent[0].audience).toEqual({ roles: ['manager'] })
    expect(t.sent[0].body).toContain('chè shan tuyết (4)')
    expect(t.sent[0].body).toContain('hỏi giá (9), khiếu nại (2), khác (1)')
    expect(t.sent[0].body).not.toContain('price')
  })
  it('runs once a week: a rerun on Wednesday is a duplicate, the next Monday is not', async () => {
    const t = setup()
    t.store.demand = { products: [{ name: 'a', count: 1 }], intents: [] }
    const at = (iso: string) => new WorkflowCoreService({ store: t.store, notifier: t.notifier, sessions: t.sessions, telegram: t.telegram, now: () => new Date(iso) })
    expect((await at('2026-11-30T01:00:00Z').run('care.demand_signals', ctx, {})).status).toBe('done') // Monday 08:00 in Vietnam
    expect((await at('2026-12-02T01:00:00Z').run('care.demand_signals', ctx, {})).status).toBe('duplicate')
    expect((await at('2026-12-07T01:00:00Z').run('care.demand_signals', ctx, {})).status).toBe('done')
  })
  it('says nothing without data', async () => {
    const t = setup()
    expect((await t.service.run('care.demand_signals', ctx, {})).status).toBe('skipped')
  })
})

describe('the notification limit and failures', () => {
  it('releases the run when the care budget is used up and reports it as limited (the route answers 429), so a retry can send', async () => {
    const t = setup()
    t.limit()
    expect(await t.service.run('care.nudge_staff', ctx, { eventId: 1 })).toMatchObject({ status: 'limited', reason: 'rate_limited' })
    expect(t.store.runs.size).toBe(0)
  })
  it('sends every notification on the care budget of its own (120 an hour), not the plugin 30', async () => {
    const t = setup()
    await t.service.run('care.nudge_staff', ctx, { eventId: 1 })
    expect(t.notifier.send.mock.calls.every((c) => JSON.stringify(c[2]) === JSON.stringify({ scope: 'workflow-core', perHour: 120 }))).toBe(true)
    expect(t.notifier.send).toHaveBeenCalledTimes(2)
  })
  it('releases the run and rethrows when the notifier fails', async () => {
    const t = setup()
    t.notifier.send.mockRejectedValueOnce(new Error('boom'))
    await expect(t.service.run('care.nudge_staff', ctx, { eventId: 1 })).rejects.toThrow('boom')
    expect(t.store.runs.size).toBe(0)
  })
  it('keeps the Vietnam day: 18:30 UTC is already tomorrow', async () => {
    const t = setup()
    const late = new WorkflowCoreService({ store: t.store, notifier: t.notifier, sessions: t.sessions, telegram: t.telegram, now: () => new Date('2026-12-02T18:30:00Z') })
    t.store.digest = { sessions: 1, waiting: 0, lines: [] }
    await late.run('care.daily_digest', ctx, {})
    expect(Array.from(t.store.runs)[0]).toContain('2026-12-03')
    expect(DAY).toBe('2026-12-02')
  })
})

describe('the fixed list and the digest lines', () => {
  it('is the enum of workflows[].ops in the manifest schema', () => {
    const schema = JSON.parse(readFileSync(join(process.cwd(), '../../platform/apps/manifest.schema.json'), 'utf-8'))
    expect(schema.properties.workflows.items.properties.ops.items.enum).toEqual([...WORKFLOW_CORE_OPS])
  })
  it('takes "topic: request" from summary_parts and nothing else of them', () => {
    expect(digestLine({ chu_de: 'Giá chè', yeu_cau: 'Hỏi giá 1 kg', trang_thai: 'đang chờ', viec_can_lam: 'gọi lại' })).toBe('Giá chè: Hỏi giá 1 kg')
    expect(digestLine({ chu_de: 'Giá chè' })).toBe('Giá chè')
    expect(digestLine({ chu_de: 5, yeu_cau: ' ' })).toBeNull()
    expect(digestLine({ chu_de: 'x'.repeat(300) })?.length).toBe(110)
  })
})
