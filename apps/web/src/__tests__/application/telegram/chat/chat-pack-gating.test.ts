// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { z } from 'zod'
import { ChatEngine } from '@/application/telegram/chat/ChatEngine'
import { menuKeyboard } from '@/application/telegram/chat/menu'
import type { ChatAction, ChatTool, ChatUser } from '@/application/telegram/chat/types'
import { TELEGRAM_TEXT } from '@/application/telegram/messages'

const KEY = 'pack-gating-test-key'
const NOW = new Date('2026-12-01T03:00:00Z')
const base: ChatUser = {
  tenant: { userId: 'u-farmer', role: 'farmer', htxCode: 'ST', htxProfileId: 'p-st' },
  userName: 'Nông dân',
  householdId: 'hh_1',
  telegramUserId: '42',
  chatId: 42,
}
const SHRIMP: ChatUser = { ...base, packs: ['shrimp-core'] }
const TEA: ChatUser = { ...base, tenant: { ...base.tenant, htxCode: 'TC' }, packs: ['tea-core'] }

const journalTool = {
  name: 'journal',
  pack: 'tea-core',
  titleVi: 'Nhật ký',
  roles: ['farmer', 'officer', 'manager'],
  routes: [],
  args: [],
  run: jest.fn(async () => ({ lines: ['Có 3 nhật ký'], source: 'Nhật ký' })),
} as unknown as ChatTool
const weatherTool = {
  name: 'weather',
  titleVi: 'Thời tiết',
  roles: ['farmer', 'officer', 'manager'],
  routes: [],
  args: [],
  run: jest.fn(async () => ({ lines: ['Trời nắng'], source: 'Thời tiết' })),
} as unknown as ChatTool
const journalAction = {
  name: 'journal.create',
  pack: 'tea-core',
  titleVi: 'Ghi nhật ký',
  risk: 'medium',
  roles: ['farmer'],
  routes: [],
  args: [],
  steps: [{ kind: 'text', slot: 'note', promptVi: 'Ghi chú:', maxLength: 50 }],
  payloadSchema: z.object({ note: z.string() }),
  consequenceVi: null,
  preview: jest.fn(async () => ['x']),
  execute: jest.fn(async () => 'Đã ghi.'),
} as unknown as ChatAction

function build() {
  const rows = new Map<string, unknown>()
  const repo = {
    conversationOf: jest.fn(async (tg: string) => rows.get(tg) ?? null),
    setFlow: jest.fn(async (f: { telegramUserId: string }) => void rows.set(f.telegramUserId, { kind: 'flow', proposalId: null, cardMessageId: null, ...f })),
    deleteConversation: jest.fn(async (tg: string) => void rows.delete(tg)),
    auditEvent: jest.fn(),
  }
  const engine = new ChatEngine({
    repo: repo as never,
    tools: [journalTool, weatherTool],
    actions: [journalAction],
    photos: {} as never,
    requests: { submit: jest.fn(async () => true) } as never,
    callbackKey: KEY,
    proposalMessages: jest.fn(async () => []),
  })
  return { engine, repo, rows }
}

const refusal = (title: string) => TELEGRAM_TEXT.packMissing(title)
beforeEach(() => jest.clearAllMocks())

describe('tea chat work needs the tea-core pack (spec §9)', () => {
  test('the menu of a cooperative without tea-core shows only the core buttons', () => {
    const labels = (packs?: readonly string[]) => menuKeyboard('farmer', 'k', packs).flat().map((b) => b.text)
    expect(labels(['shrimp-core'])).toEqual(['Hỏi'])
    expect(labels([])).toEqual(['Hỏi'])
    expect(labels(['tea-core'])).toEqual(['Hôm nay', 'Ghi nhật ký', 'Báo bệnh', 'Hỏi'])
    expect(menuKeyboard('manager', 'k', ['x']).flat().map((b) => b.text)).toEqual(['Việc cần duyệt', 'Hỏi'])
  })

  test('the engine menu uses the packs of the user', async () => {
    const { engine } = build()
    const shrimp = await engine.menu(SHRIMP)
    expect(shrimp.replies[0].buttons!.flat().map((b) => b.text)).toEqual(['Hỏi'])
    const tea = await engine.menu(TEA)
    expect(tea.replies[0].buttons!.flat().map((b) => b.text)).toContain('Ghi nhật ký')
  })

  test('a tea tool typed or intended by a cooperative without the pack is refused and does not run', async () => {
    const { engine } = build()
    const typed = await engine.onText(SHRIMP, 'nhật ký', NOW)
    expect(typed.replies[0].text).toBe(refusal('Nhật ký'))
    const intent = await engine.applyIntent(SHRIMP, { type: 'tool', name: 'journal', args: {} }, NOW)
    expect(intent[0].text).toBe(refusal('Nhật ký'))
    expect(journalTool.run).not.toHaveBeenCalled()
  })

  test('a core tool still runs, and a tea cooperative still runs the tea tool', async () => {
    const { engine } = build()
    expect((await engine.applyIntent(SHRIMP, { type: 'tool', name: 'weather', args: {} }, NOW))[0].text).toContain('Trời nắng')
    expect((await engine.applyIntent(TEA, { type: 'tool', name: 'journal', args: {} }, NOW))[0].text).toContain('Có 3 nhật ký')
  })

  test('a tea action is refused at the start, by intent and by an old menu button, and no flow is stored', async () => {
    const { engine, repo } = build()
    const intent = await engine.applyIntent(SHRIMP, { type: 'action', name: 'journal.create', args: {} }, NOW)
    expect(intent[0].text).toBe(refusal('Ghi nhật ký'))
    const menu = await engine.onCallback(SHRIMP, { telegramUserId: '42', c: 'menu', s: 'journal', chatId: 42, messageId: 9 }, NOW)
    expect(menu.replies.map((r) => r.text)).toContain(refusal('Ghi nhật ký'))
    expect(repo.setFlow).not.toHaveBeenCalled()
  })

  test('the menu button of a tea tool is refused too', async () => {
    const today = { ...journalTool, name: 'today', titleVi: 'Hôm nay' } as unknown as ChatTool
    const eng = new ChatEngine({ repo: { deleteConversation: jest.fn(), conversationOf: jest.fn() } as never, tools: [today], actions: [], photos: {} as never, requests: {} as never, callbackKey: KEY, proposalMessages: jest.fn(async () => []) })
    const res = await eng.onCallback(SHRIMP, { telegramUserId: '42', c: 'menu', s: 'today', chatId: 42, messageId: 9 }, NOW)
    expect(res.replies.map((r) => r.text)).toContain(refusal('Hôm nay'))
  })

  test('an open flow of a tea action is refused when the cooperative has no pack, on a step press and on typed text', async () => {
    const { engine, rows } = build()
    const flow = { telegramUserId: '42', kind: 'flow', flow: 'journal.create', step: 0, state: {}, token: 'tok', cardMessageId: null, expiresAt: new Date(NOW.getTime() + 60_000), proposalId: null }
    rows.set('42', flow)
    const typed = await engine.onText(SHRIMP, 'ghi chú', NOW)
    expect(typed.replies[0].text).toBe(refusal('Ghi nhật ký'))
    const pressed = await engine.onCallback(SHRIMP, { telegramUserId: '42', c: 'tok', s: 'x', chatId: 42, messageId: 9 }, NOW)
    expect(pressed.answer_callback?.text).toBe(refusal('Ghi nhật ký'))
    expect(journalAction.execute).not.toHaveBeenCalled()
  })
})

describe('ChatUserResolver packs', () => {
  const link = { userId: 'u1', telegramUserId: '42', chatId: '42', htxCode: 'ST', userName: 'A' } as never
  const source = (enabledPacks?: (h: string) => Promise<string[]>) => ({
    roles: { read: async () => ({ enabled: true, htxCode: 'ST', roles: ['farmer'] }) },
    htxProfileId: async () => 'p-st',
    householdId: async () => null,
    ...(enabledPacks && { enabledPacks }),
  })

  test('the user carries the packs of the cooperative', async () => {
    const { ChatUserResolver } = await import('@/application/telegram/chat/ChatUserResolver')
    const user = await new ChatUserResolver(source(async (htx) => (htx === 'ST' ? ['shrimp-core'] : []))).resolve(link)
    expect(user?.packs).toEqual(['shrimp-core'])
  })
})
