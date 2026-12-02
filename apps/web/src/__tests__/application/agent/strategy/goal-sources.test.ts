/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { goalContext, goalDefs, parseStrategy, seasonFigures, type GoalSourceDeps, type StrategyApp } from '@/application/agent/strategy/goal-sources'
import { AppReadFailedError } from '@/application/agent/app-actions/apps-actor-client'

jest.mock('@/infrastructure/db/prisma.client', () => ({ prisma: {} }))
jest.mock('@/application/agent/strategy/season-figures', () => ({ seasonFigures: jest.fn() }))

const SHRIMP: StrategyApp = {
  appId: 'shrimp-farm',
  figuresPath: '/internal/reads/quarter-figures',
  goals: [{ key: 'shrimp-farm.harvest_kg', labelVi: 'Sản lượng tôm', unitVi: 'kg', direction: 'up', cumulative: true }],
}
const RICE: StrategyApp = {
  appId: 'rice-coop',
  figuresPath: '/internal/reads/quarter-figures',
  goals: [{ key: 'rice-coop.harvest_kg', labelVi: 'Sản lượng lúa', unitVi: 'kg', direction: 'up', cumulative: true }],
}
const CORE = { yield_kg: 100, journal_on_time_rate: 90, diseased_parcel_rate: 5, shop_revenue_vnd: 7 }

function deps(over: Partial<GoalSourceDeps> = {}): GoalSourceDeps {
  return {
    hasTeaPack: async () => false,
    strategyApps: async () => [SHRIMP],
    readApp: jest.fn(async () => ({ status: 200, body: { figures: { harvest_kg: 1234.5 } } })),
    coreFigures: jest.fn(async () => CORE),
    ...over,
  }
}

describe('goalDefs', () => {
  it('a non-tea cooperative with shrimp-farm enabled has the core goal and the shrimp goal only', async () => {
    expect((await goalDefs('TC', deps())).map((g) => g.key)).toEqual(['journal_on_time_rate', 'shrimp-farm.harvest_kg'])
  })

  it('a tea cooperative has today\'s four keys', async () => {
    const defs = await goalDefs('TC', deps({ hasTeaPack: async () => true, strategyApps: async () => [] }))
    expect(defs.map((g) => g.key).sort()).toEqual(['diseased_parcel_rate', 'journal_on_time_rate', 'shop_revenue_vnd', 'yield_kg'])
    expect(defs.filter((g) => g.cumulative).map((g) => g.key).sort()).toEqual(['shop_revenue_vnd', 'yield_kg'])
  })

  it('a disabled plugin contributes nothing: strategyApps lists enabled apps only', async () => {
    expect((await goalDefs('TC', deps({ strategyApps: async () => [] }))).map((g) => g.key)).toEqual(['journal_on_time_rate'])
  })
})

describe('seasonFigures', () => {
  it('reads the plugin for the quarter and prefixes its keys; core figures only for the goals it has', async () => {
    const d = deps()
    const out = await seasonFigures('TC', '2026-Q4', d)
    expect(d.readApp).toHaveBeenCalledWith({ appId: 'shrimp-farm', path: '/internal/reads/quarter-figures', query: 'season=2026-Q4', htxCode: 'TC' })
    expect(out).toEqual({ figures: { journal_on_time_rate: 90, 'shrimp-farm.harvest_kg': 1234.5 }, warnings: [] })
  })

  it.each([
    ['a timeout', async () => { throw new AppReadFailedError('timeout') }],
    ['a 500', async () => ({ status: 500, body: { error: 'x' } })],
    ['a 401', async () => ({ status: 401, body: {} })],
    ['a string value', async () => ({ status: 200, body: { figures: { harvest_kg: '12' } } })],
    ['a NaN value', async () => ({ status: 200, body: { figures: { harvest_kg: NaN } } })],
    ['no figures object', async () => ({ status: 200, body: { harvest_kg: 12 } })],
    ['an array', async () => ({ status: 200, body: { figures: [1] } })],
    ['a null body', async () => ({ status: 200, body: null })],
  ])('%s gives null goals for that plugin, one warning, and the other plugin still plans', async (_name, failing) => {
    const readApp = jest.fn(async (call: { appId: string }) =>
      call.appId === 'shrimp-farm' ? await failing() : { status: 200, body: { figures: { harvest_kg: 9 } } }
    )
    const out = await seasonFigures('TC', '2026-Q4', deps({ strategyApps: async () => [SHRIMP, RICE], readApp: readApp as never }))
    expect(out.figures['shrimp-farm.harvest_kg']).toBeNull()
    expect(out.figures['rice-coop.harvest_kg']).toBe(9)
    expect(out.figures.journal_on_time_rate).toBe(90)
    expect(out.warnings).toEqual(['shrimp-farm: không đọc được số liệu'])
  })

  it('a plugin read that never answers degrades at the 5 s deadline, and the timer is cleared on a fast read', async () => {
    jest.useFakeTimers()
    try {
      const hang = deps({ readApp: jest.fn(() => new Promise<never>(() => undefined)) })
      const pending = seasonFigures('TC', '2026-Q4', hang)
      await jest.advanceTimersByTimeAsync(4_999)
      let settled = false
      void pending.then(() => { settled = true })
      await jest.advanceTimersByTimeAsync(0)
      expect(settled).toBe(false)
      await jest.advanceTimersByTimeAsync(1)
      expect(await pending).toEqual({
        figures: { journal_on_time_rate: 90, 'shrimp-farm.harvest_kg': null },
        warnings: ['shrimp-farm: không đọc được số liệu'],
      })
      expect(jest.getTimerCount()).toBe(0)
      await seasonFigures('TC', '2026-Q4', deps())
      expect(jest.getTimerCount()).toBe(0)
    } finally {
      jest.useRealTimers()
    }
  })

  it('reads a key only when the plugin sent it itself: constructor and toString are not figures', async () => {
    const hostile: StrategyApp = {
      appId: 'shrimp-farm',
      figuresPath: '/p',
      goals: [
        { key: 'shrimp-farm.constructor', labelVi: 'x', unitVi: 'kg', direction: 'up', cumulative: false },
        { key: 'shrimp-farm.toString', labelVi: 'y', unitVi: 'kg', direction: 'up', cumulative: false },
      ],
    }
    const out = await seasonFigures('TC', '2026-Q4', deps({ strategyApps: async () => [hostile], readApp: jest.fn(async () => ({ status: 200, body: { figures: {} } })) }))
    expect(out.figures).toMatchObject({ 'shrimp-farm.constructor': null, 'shrimp-farm.toString': null })
    expect(out.warnings).toEqual([])
  })

  it('a context resolves the tea pack and the apps once for any number of seasons, and tea-off skips the tea figures', async () => {
    const d = deps()
    const hasTeaPack = jest.spyOn(d, 'hasTeaPack')
    const strategyApps = jest.spyOn(d, 'strategyApps')
    const ctx = await goalContext('TC', d)
    await goalDefs('TC', d, ctx)
    for (const season of ['2026-Q4', '2025-Q4', '2026-Q3']) await seasonFigures('TC', season, d, ctx)
    expect(hasTeaPack).toHaveBeenCalledTimes(1)
    expect(strategyApps).toHaveBeenCalledTimes(1)
    expect(d.coreFigures).toHaveBeenCalledWith('TC', '2026-Q4', false)
  })

  it('drops unknown keys the plugin sends', async () => {
    const readApp = jest.fn(async () => ({ status: 200, body: { figures: { harvest_kg: 5, secret: 1 } } }))
    const out = await seasonFigures('TC', '2026-Q4', deps({ readApp }))
    expect(Object.keys(out.figures)).toEqual(['journal_on_time_rate', 'shrimp-farm.harvest_kg'])
  })
})

describe('parseStrategy', () => {
  const manifest = {
    reads: { provide: [{ name: 'quarter-figures', path: '/internal/reads/quarter-figures' }] },
    strategy: { figures_read: 'quarter-figures', goals: [{ key: 'harvest_kg', label_vi: 'Sản lượng', unit_vi: 'kg', direction: 'up', cumulative: true }] },
  }
  it('prefixes the key with the app id', () => {
    expect(parseStrategy('shrimp-farm', manifest)?.goals[0]).toMatchObject({ key: 'shrimp-farm.harvest_kg', cumulative: true })
  })
  it('is null for a manifest without strategy, or whose figures_read names nothing provided', () => {
    expect(parseStrategy('x', { reads: manifest.reads })).toBeNull()
    expect(parseStrategy('x', { ...manifest, strategy: { ...manifest.strategy, figures_read: 'other' } })).toBeNull()
  })
})
