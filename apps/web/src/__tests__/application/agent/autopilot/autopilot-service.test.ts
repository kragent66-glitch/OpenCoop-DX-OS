/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { AutopilotService, ReauthRequiredError } from '@/application/agent/autopilot/AutopilotService'
import { AppActionCatalog, type AgentAppRecord } from '@/application/agent/app-actions/AppActionCatalog'
import { disabledConfig, type AutopilotConfig } from '@/domain/agent/autopilot'
import type { AutopilotRepository } from '@/domain/agent/ports/AutopilotRepository'
import { ValidationError } from '@/domain/errors'

const NOW = new Date('2026-11-27T05:00:00.000Z')
const nowSeconds = NOW.getTime() / 1000

const note = { title_vi: 'Ghi chú', approver_roles: ['manager', 'officer'] as ('manager' | 'officer')[], path: '/a', payload: { type: 'object', properties: { text: { type: 'string', maxLength: 10 } } } }
const shop: AgentAppRecord = {
  appId: 'tea-shop',
  htxCodes: ['TC'],
  agent: {
    actions: [
      { ...note, name: 'note.add', risk: 'low' },
      { ...note, name: 'price.review', risk: 'medium' },
      { ...note, name: 'promotion.create', risk: 'low', money: true },
      { ...note, name: 'spray.log', risk: 'low', food_safety: true },
    ],
  },
}
const appCatalog = async () => {
  const catalog = new AppActionCatalog({ listAgentApps: async () => [shop], expireOrphaned: async () => 0 }, async () => ({}))
  await catalog.ensure()
  return catalog
}

function build(config: AutopilotConfig = disabledConfig('TC'), rates: { kind: string; sample: number; matched: number }[] = [], apps?: AppActionCatalog) {
  const repo = {
    get: jest.fn(async () => config),
    matchRates: jest.fn(async () => rates),
    dayCounts: jest.fn(async () => ({ autoRuns: 3, blocked: 1, failuresLastHour: 0 })),
    dayItems: jest.fn(async () => [] as unknown[]),
    countPending: jest.fn(async () => 2),
    enable: jest.fn(async () => undefined),
    stop: jest.fn(async () => ({ returned: 4 })),
  }
  const notifier = { enabled: jest.fn(async () => undefined), stopped: jest.fn(async () => undefined) }
  const service = new AutopilotService({ autopilot: repo as unknown as AutopilotRepository, notifier, now: () => NOW, apps })
  return { repo, notifier, service }
}

const enableInput = {
  htxCode: 'TC',
  userId: 'mgr-1',
  userName: 'Lan',
  unlockedKinds: [] as string[],
  dailyCap: 20,
  acknowledged: true,
  authTime: nowSeconds - 60,
  now: NOW,
}

describe('AutopilotService.view', () => {
  test('rates are computed from the decided sample and warn under 90% (test 25)', async () => {
    const { service, repo } = build(disabledConfig('TC'), [{ kind: 'notification.internal', sample: 10, matched: 8 }, { kind: 'app.tea-shop.note.add', sample: 20, matched: 19 }], await appCatalog())
    const view = await service.view('TC')
    const kind = (name: string) => view.kinds.find((k) => k.kind === name)!
    expect(kind('notification.internal')).toMatchObject({ match_rate: 0.8, sample: 10, warning: true })
    expect(kind('app.tea-shop.note.add')).toMatchObject({ match_rate: 0.95, sample: 20, warning: false })
    // The sample is the last 30 days.
    expect(repo.matchRates).toHaveBeenCalledWith('TC', new Date(NOW.getTime() - 30 * 86_400_000))
  })

  test('lists only low, auto kinds that are neither money nor food safety: built-in and the apps of the cooperative', async () => {
    const view = await build(disabledConfig('TC'), [], await appCatalog()).service.view('TC')
    expect(view.kinds.map((k) => k.kind).sort()).toEqual(['app.tea-shop.note.add', 'notification.internal'])
    for (const k of view.kinds) expect(k).toMatchObject({ autonomy: 'auto', risk: 'low', window_minutes: 0 })
    // A medium built-in and a medium, money or food-safety app action are not on the screen.
    expect(view.kinds.find((k) => k.kind === 'journal.reject')).toBeUndefined()
    expect(view.kinds.find((k) => k.kind === 'app.tea-shop.price.review')).toBeUndefined()
    expect(view.kinds.find((k) => k.kind === 'app.tea-shop.promotion.create')).toBeUndefined()
    expect(view.kinds.find((k) => k.kind === 'app.tea-shop.spray.log')).toBeUndefined()
  })

  test('the view says which kinds passed the probation', async () => {
    const view = await build(disabledConfig('TC'), [{ kind: 'notification.internal', sample: 10, matched: 9 }, { kind: 'app.tea-shop.note.add', sample: 9, matched: 9 }], await appCatalog()).service.view('TC')
    expect(view.kinds.find((k) => k.kind === 'notification.internal')!.probation_passed).toBe(true)
    expect(view.kinds.find((k) => k.kind === 'app.tea-shop.note.add')!.probation_passed).toBe(false)
  })

  test('another cooperative does not see the app action', async () => {
    const view = await build(disabledConfig('LB'), [], await appCatalog()).service.view('LB')
    expect(view.kinds.map((k) => k.kind)).toEqual(['notification.internal'])
  })

  test('shows the mode and today\'s counts; the stored unlocked kinds are filtered to the eligible ones', async () => {
    const on: AutopilotConfig = { ...disabledConfig('TC'), enabled: true, enabledByName: 'Lan', enabledAt: NOW, unlockedKinds: ['miniapp.remove', 'notification.internal'], dailyCap: 30 }
    const view = await build(on).service.view('TC')
    expect(view).toMatchObject({ enabled: true, enabled_by_name: 'Lan', daily_cap: 30, today: { ran: 3, blocked: 1, pending: 2 } })
    expect(view.unlocked_kinds).toEqual(['notification.internal'])
  })

  test('today.items lists each run with its kind, title, one-line preview, time and status', async () => {
    const { service, repo } = build(disabledConfig('TC'), [], await appCatalog())
    const ranAt = new Date('2026-11-27T04:30:00.000Z')
    repo.dayItems.mockResolvedValue([
      { id: 'p-1', kind: 'app.tea-shop.note.add', payload: { text: 'hi' }, decidedAt: ranAt, status: 'executed' },
      { id: 'p-2', kind: 'notification.internal', payload: { template: 'sensor_silent', slots: { parcel_code: 'P-01', sensor: 'soil_moisture', hours: 12 }, subjects: [] }, decidedAt: ranAt, status: 'failed' },
    ])
    const view = await service.view('TC')
    expect(repo.dayItems).toHaveBeenCalledWith('TC', expect.any(Date))
    expect(view.today.items).toHaveLength(2)
    expect(view.today.items[0]).toEqual({ proposal_id: 'p-1', kind: 'app.tea-shop.note.add', title_vi: 'Ghi chú', preview: 'Ghi chú', ran_at: ranAt.toISOString(), status: 'executed' })
    expect(view.today.items[1]).toMatchObject({ proposal_id: 'p-2', kind: 'notification.internal', title_vi: 'Thông báo nội bộ', status: 'failed' })
    expect(view.today.items[1].preview).toContain('Cảm biến')
  })
})

describe('AutopilotService.enable', () => {
  test('turns the mode on, ignores unlockedKinds, saves the screen as a snapshot and tells the notifier', async () => {
    const { service, repo, notifier } = build(disabledConfig('TC'))
    await service.enable({ ...enableInput, unlockedKinds: ['miniapp.install', 'no.such.kind', '__proto__'] })
    expect(repo.enable).toHaveBeenCalledWith('TC', {
      userId: 'mgr-1',
      userName: 'Lan',
      unlockedKinds: [],
      dailyCap: 20,
      snapshot: expect.objectContaining({ daily_cap: 20, acknowledged: true }),
    })
    const snapshot = (repo.enable.mock.calls[0] as unknown as [string, { snapshot: { kinds: { kind: string }[] } }])[1].snapshot
    expect(snapshot.kinds.map((k) => k.kind)).toEqual(['notification.internal'])
    expect(notifier.enabled).toHaveBeenCalledWith('TC', 'Lan', [], 20)
  })

  test('re-enabling keeps what the unlocked_kinds column already held', async () => {
    const { service, repo } = build({ ...disabledConfig('TC'), unlockedKinds: ['miniapp.install'] })
    await service.enable({ ...enableInput, unlockedKinds: ['journal.reject'] })
    expect(repo.enable).toHaveBeenCalledWith('TC', expect.objectContaining({ unlockedKinds: ['miniapp.install'] }))
  })

  test('the enable screen lists no kind the manager may not approve, as the tick would refuse it', async () => {
    const officerOnly: AgentAppRecord = { appId: 'desk', htxCodes: ['TC'], agent: { actions: [{ ...note, name: 'ping', risk: 'low', approver_roles: ['officer'] }] } }
    const catalog = new AppActionCatalog({ listAgentApps: async () => [officerOnly], expireOrphaned: async () => 0 }, async () => ({}))
    await catalog.ensure()
    const view = await build(disabledConfig('TC'), [], catalog).service.view('TC')
    expect(view.kinds.map((k) => k.kind)).toEqual(['notification.internal'])
  })

  test('a sign-in older than five minutes, or unknown, needs a fresh one and writes nothing', async () => {
    const { service, repo } = build(disabledConfig('TC'))
    await expect(service.enable({ ...enableInput, authTime: nowSeconds - 301 })).rejects.toBeInstanceOf(ReauthRequiredError)
    await expect(service.enable({ ...enableInput, authTime: undefined })).rejects.toBeInstanceOf(ReauthRequiredError)
    expect(repo.enable).not.toHaveBeenCalled()
    await expect(service.enable({ ...enableInput, authTime: nowSeconds - 299 })).resolves.toBeDefined()
  })

  test('refuses without the acknowledgement or with a bad cap', async () => {
    const { service, repo } = build()
    await expect(service.enable({ ...enableInput, acknowledged: false })).rejects.toBeInstanceOf(ValidationError)
    for (const dailyCap of [0, 51, 2.5]) {
      await expect(service.enable({ ...enableInput, dailyCap })).rejects.toBeInstanceOf(ValidationError)
    }
    expect(repo.enable).not.toHaveBeenCalled()
  })

  test('a failed Telegram notice does not undo the change', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const { service, notifier } = build(disabledConfig('TC'))
    notifier.enabled.mockRejectedValueOnce(new Error('outbox down'))
    await expect(service.enable(enableInput)).resolves.toBeDefined()
  })
})

describe('AutopilotService.stop', () => {
  test('stops with reason manual, answers how many windows went back, and tells people', async () => {
    const { service, repo, notifier } = build()
    expect(await service.stop('TC', 'off-1')).toEqual({ returned: 4 })
    expect(repo.stop).toHaveBeenCalledWith('TC', 'manual', 'off-1')
    expect(notifier.stopped).toHaveBeenCalledWith('TC', 'manual', 4, 50)
  })

  test('already off answers null and tells nobody', async () => {
    const { service, repo, notifier } = build()
    repo.stop.mockResolvedValueOnce(null as never)
    expect(await service.stop('TC', 'off-1')).toBeNull()
    expect(notifier.stopped).not.toHaveBeenCalled()
  })
})
