/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { WorkflowCoreService } from '@/application/workflow-core/WorkflowCoreService'
import { FEEDBACK_ASKED_OP, WORKFLOW_CORE_OPS } from '@/domain/workflow-core/ops'
import { digestLine } from '@/infrastructure/db/workflow-core/PostgresWorkflowCoreStore'
import type { CareSessionFacts, DayDigest, DemandSignals, WorkflowCoreStore, WorkflowRunKey } from '@/domain/workflow-core/ops'
import type { AppNotification, AppNotifyResult } from '@/domain/apps/ports/AppNotifier'

jest.mock('@/infrastructure/db/prisma.client', () => ({ prisma: {} }))

const NOW = new Date('2026-12-02T10:00:00Z') // 17:00 in Vietnam
const DAY = '2026-12-02'
const SESSION = '11111111-1111-4111-8111-111111111111'
const ctx = { appId: 'tea-shop', manifest: { name: 'Cửa hàng chè' }, htxCode: 'TC', htxProfileId: 'htx-tc' }

class FakeStore implements WorkflowCoreStore {
  runs = new Set<string>()
  sessions = new Map<string, CareSessionFacts>()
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
  async careHtxCodes() {
    return ['TC']
  }
  async careSession(htxCode: string, id: string) {
    const found = this.sessions.get(id)
    return found && htxCode === 'TC' ? found : null
  }
  async wasAsked(_htx: string, id: string) {
    return Array.from(this.runs).some((r) => r.startsWith(`${FEEDBACK_ASKED_OP}|TC|${id}|`))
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
  if (session) store.sessions.set(SESSION, { id: SESSION, status: 'open', channel: 'telegram', externalUserId: '555', assignedTo: null, lastMessageAt: new Date('2026-11-30T10:00:00Z'), ...session })
  const sent: AppNotification[] = []
  let result: AppNotifyResult = { limited: false, queued: { in_app: 1, telegram: 0 } }
  const notifier = { send: jest.fn(async (_c: unknown, n: AppNotification) => { sent.push(n); return result }) }
  const sessions = { recordAssistantTurn: jest.fn(async () => undefined) }
  const telegram = { enqueue: jest.fn(async () => undefined) }
  const service = new WorkflowCoreService({ store, notifier, sessions, telegram, now: () => NOW })
  return { store, sent, notifier, sessions, telegram, service, limit: () => { result = { limited: true } } }
}

describe('care.nudge_staff', () => {
  it('notifies the officers and the manager, once a day for one session', async () => {
    const t = setup()
    expect(await t.service.run('care.nudge_staff', ctx, { subject: SESSION })).toEqual({ htxCode: 'TC', status: 'done' })
    expect(t.sent).toHaveLength(1)
    expect(t.sent[0].audience).toEqual({ roles: ['officer', 'manager'] })
    expect(t.sent[0].channels).toEqual(['in_app', 'telegram'])
    expect(await t.service.run('care.nudge_staff', ctx, { subject: SESSION })).toEqual({ htxCode: 'TC', status: 'duplicate' })
    expect(t.sent).toHaveLength(1)
  })
  it('reads the session from the payload when the subject is not one', async () => {
    const t = setup()
    expect((await t.service.run('care.nudge_staff', ctx, { payload: { session_id: SESSION } })).status).toBe('done')
  })
  it.each([
    ['a session of another cooperative or one that does not exist', null],
    ['a closed session', { status: 'closed' as const }],
  ])('does nothing for %s', async (_name, session) => {
    const t = setup(session)
    expect(await t.service.run('care.nudge_staff', ctx, { subject: SESSION })).toMatchObject({ status: 'skipped' })
    expect(t.sent).toHaveLength(0)
  })
  it('skips a subject that is not a session id, without touching the store', async () => {
    const t = setup()
    expect(await t.service.run('care.nudge_staff', ctx, { subject: "x'; drop" })).toMatchObject({ status: 'skipped', reason: 'no_session' })
  })
})

describe('care.handoff_notify', () => {
  it('notifies the assignee only', async () => {
    const t = setup({ status: 'handed_off', assignedTo: 'user-7' })
    expect((await t.service.run('care.handoff_notify', ctx, { subject: SESSION })).status).toBe('done')
    expect(t.sent[0].audience).toEqual({ users: ['user-7'] })
  })
  it('notifies the officers when nobody took it', async () => {
    const t = setup({ status: 'handed_off', assignedTo: null })
    await t.service.run('care.handoff_notify', ctx, { subject: SESSION })
    expect(t.sent[0].audience).toEqual({ roles: ['officer'] })
  })
  it('is idempotent for the same session and day', async () => {
    const t = setup({ status: 'handed_off' })
    await t.service.run('care.handoff_notify', ctx, { subject: SESSION })
    expect((await t.service.run('care.handoff_notify', ctx, { subject: SESSION })).status).toBe('duplicate')
    expect(t.sent).toHaveLength(1)
  })
})

describe('care.feedback_request', () => {
  const input = { subject: 'order-1', payload: { session_id: SESSION } }
  it('asks one fixed polite question in the telegram chat and records the session as asked', async () => {
    const t = setup()
    expect((await t.service.run('care.feedback_request', ctx, input)).status).toBe('done')
    expect(t.sessions.recordAssistantTurn).toHaveBeenCalledWith('TC', SESSION, expect.stringContaining('ý kiến'), null)
    expect(t.telegram.enqueue).toHaveBeenCalledWith([expect.objectContaining({ htxCode: 'TC', chatId: '555', op: 'send', purpose: 'reply' })])
    expect(await t.store.wasAsked('TC', SESSION)).toBe(true)
  })
  it('does not ask the same session twice, even for another order', async () => {
    const t = setup()
    await t.service.run('care.feedback_request', ctx, input)
    expect(await t.service.run('care.feedback_request', ctx, { ...input, subject: 'order-2' })).toMatchObject({ status: 'skipped', reason: 'already_asked' })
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
  it.each([['no session in the event', { subject: 'order-1', payload: {} }], ['a session of another cooperative', { subject: 'o', payload: { session_id: '22222222-2222-4222-8222-222222222222' } }]])(
    'skips %s',
    async (_name, body) => {
      const t = setup()
      expect((await t.service.run('care.feedback_request', ctx, body)).status).toBe('skipped')
      expect(t.telegram.enqueue).not.toHaveBeenCalled()
    },
  )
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
    t.store.demand = { products: [{ name: 'chè shan tuyết', count: 4 }], intents: [{ name: 'hỏi giá', count: 9 }] }
    expect((await t.service.run('care.demand_signals', ctx, {})).status).toBe('done')
    expect(t.sent[0].audience).toEqual({ roles: ['manager'] })
    expect(t.sent[0].body).toContain('chè shan tuyết (4)')
    expect(t.sent[0].body).toContain('hỏi giá (9)')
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
  it('releases the run when the app hit its hourly limit, so the retry can send', async () => {
    const t = setup()
    t.limit()
    expect(await t.service.run('care.nudge_staff', ctx, { subject: SESSION })).toMatchObject({ status: 'skipped', reason: 'rate_limited' })
    expect(t.store.runs.size).toBe(0)
  })
  it('releases the run and rethrows when the notifier fails', async () => {
    const t = setup()
    t.notifier.send.mockRejectedValueOnce(new Error('boom'))
    await expect(t.service.run('care.nudge_staff', ctx, { subject: SESSION })).rejects.toThrow('boom')
    expect(t.store.runs.size).toBe(0)
  })
  it('keeps the Vietnam day: 18:30 UTC is already tomorrow', async () => {
    const t = setup()
    const late = new WorkflowCoreService({ store: t.store, notifier: t.notifier, sessions: t.sessions, telegram: t.telegram, now: () => new Date('2026-12-02T18:30:00Z') })
    await late.run('care.nudge_staff', ctx, { subject: SESSION })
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
