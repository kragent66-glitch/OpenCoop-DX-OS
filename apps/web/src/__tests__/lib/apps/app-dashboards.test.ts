/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { InstalledApp } from '@/domain/entities/installed-app'
import { createCardFetcher, loadAppCards, parseCards, type AppCard } from '@/lib/apps/app-dashboards'
import { logger } from '@/lib/logger'

const base: InstalledApp = {
  id: 'shrimp-farm', name: 'Nuôi tôm', version: '0.1.0',
  menu: [{ label: 'Nuôi tôm', path: '/', roles: ['manager', 'officer'] }], publicPrefixes: [], feed: null,
}
const withBoard = (over: Partial<InstalledApp> = {}): InstalledApp => ({
  ...base,
  dashboards: [{ id: 'tank-overview', path: '/dashboards/tank-overview', roles: ['manager', 'officer'] }],
  ...over,
})
const card = (over: Record<string, unknown> = {}) => ({ label_vi: 'Ao đang nuôi', value: 12, unit: 'ao', status: 'ok', href: '/ponds', ...over })

describe('parseCards drops what it cannot trust', () => {
  test.each([[1234567, '1.234.567'], [12.5, '12,5'], [0, '0'], [1.005, '1,01'], [0.1 + 0.2, '0,3']])('number %s is shown as %s', (value, text) => {
    expect(parseCards({ cards: [card({ value })] })[0].value).toBe(text)
  })

  test('a string value is shown as it is, and the 20 character limit applies to the formatted number', () => {
    expect(parseCards({ cards: [card({ value: '1234567' })] })[0].value).toBe('1234567')
    expect(parseCards({ cards: [card({ value: 123456789012345678 })] })).toEqual([])
  })

  test('keeps a good card, value as text', () => {
    expect(parseCards({ cards: [card()] })).toEqual([{ label: 'Ao đang nuôi', value: '12', unit: 'ao', status: 'ok', href: '/ponds' }])
  })

  test('unit and href are optional, status defaults to ok', () => {
    expect(parseCards({ cards: [{ label_vi: 'A', value: 'x' }] })).toEqual([{ label: 'A', value: 'x', status: 'ok' }])
  })

  test('at most 12 cards, the rest dropped', () => {
    expect(parseCards({ cards: Array.from({ length: 13 }, (_, i) => card({ label_vi: `A${i}` })) })).toHaveLength(12)
  })

  test('a 40 char label is kept, 41 drops the card', () => {
    expect(parseCards({ cards: [card({ label_vi: 'x'.repeat(40) })] })).toHaveLength(1)
    expect(parseCards({ cards: [card({ label_vi: 'x'.repeat(41) })] })).toEqual([])
  })

  test.each([[''], ['   '], [5], [null]])('label %j drops the card', label_vi => {
    expect(parseCards({ cards: [card({ label_vi })] })).toEqual([])
  })

  test('a 20 char value is kept, 21 drops the card', () => {
    expect(parseCards({ cards: [card({ value: 'x'.repeat(20) })] })).toHaveLength(1)
    expect(parseCards({ cards: [card({ value: 'x'.repeat(21) })] })).toEqual([])
  })

  test.each([[null], [undefined], [true], [{}], [NaN], [Infinity], ['']])('value %j drops the card', value => {
    expect(parseCards({ cards: [card({ value })] })).toEqual([])
  })

  test('a 16 char unit is kept, 17 or a non-string drops the card', () => {
    expect(parseCards({ cards: [card({ unit: 'x'.repeat(16) })] })).toHaveLength(1)
    expect(parseCards({ cards: [card({ unit: 'x'.repeat(17) })] })).toEqual([])
    expect(parseCards({ cards: [card({ unit: 3 })] })).toEqual([])
  })

  test.each([['bad'], [7], [null], [undefined]])('status %j becomes ok', status => {
    expect(parseCards({ cards: [card({ status })] })[0].status).toBe('ok')
  })

  test.each([['warn'], ['alert']])('status %s is kept', status => {
    expect(parseCards({ cards: [card({ status })] })[0].status).toBe(status)
  })

  test.each([
    ['https://evil.example/x'], ['//evil.example'], ['/a/../b'], ['/..'], ['relative'], ['/a\\b'], ['/a/%2e%2e/b'],
    ['/a%2fb'], ['javascript:alert(1)'], [3], ['/a b'], ['/a?x=<script>'],
  ])('href %j drops the card', href => {
    expect(parseCards({ cards: [card({ href })] })).toEqual([])
  })

  test.each([['/'], ['/ponds'], ['/ponds/3?tab=a'], ['/ponds/']])('href %j is kept', href => {
    expect(parseCards({ cards: [card({ href })] })[0].href).toBe(href)
  })

  test('one bad card does not drop the others', () => {
    expect(parseCards({ cards: ['x', null, card({ value: null }), card()] })).toHaveLength(1)
  })

  test('hostile text stays text', () => {
    expect(parseCards({ cards: [card({ label_vi: '<script>alert(1)</script>' })] })[0].label).toBe('<script>alert(1)</script>')
  })

  test.each([[null], ['x'], [[]], [42], [{}], [{ cards: 'x' }], [{ cards: { a: 1 } }]])('not a usable body: %j throws', raw => {
    expect(() => parseCards(raw)).toThrow()
  })
})

describe('createCardFetcher', () => {
  const body = JSON.stringify({ cards: [card()] })
  let logError: jest.SpyInstance
  let time: number
  const setup = (fetchImpl: jest.Mock) =>
    createCardFetcher({ getToken: async () => 'tok', fetchImpl: fetchImpl as unknown as typeof fetch, now: () => time })
  const call = (fetch: ReturnType<typeof setup>, role: 'manager' | 'officer' = 'manager', htx = 'ST') =>
    fetch(withBoard(), '/dashboards/tank-overview', role, htx)
  beforeEach(() => {
    process.env.CORE_GATEWAY_URL = 'http://gateway'
    time = 1000
    logError = jest.spyOn(logger, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => logError.mockRestore())

  test('sends the bearer token to the dashboard path and returns cards with the app and a shell href', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(new Response(body))
    const cards = await call(setup(fetchImpl))
    expect(cards).toEqual([
      { appId: 'shrimp-farm', appName: 'Nuôi tôm', label: 'Ao đang nuôi', value: '12', unit: 'ao', status: 'ok', href: '/manager/apps/shrimp-farm/ponds' },
    ])
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('http://gateway/apps/shrimp-farm/dashboards/tank-overview')
    expect(init.headers).toEqual({ authorization: 'Bearer tok', accept: 'application/json' })
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  test('a card keeps no link for a role the app has no menu entry for', async () => {
    const noMenu = withBoard({ menu: [{ label: 'x', path: '/', roles: ['officer'] }] })
    const cards = await setup(jest.fn().mockImplementation(async () => new Response(body)))(noMenu, '/dashboards/tank-overview', 'manager', 'ST')
    expect(cards).toHaveLength(1)
    expect(cards[0].href).toBeUndefined()
  })

  test('the href is built under the role of the caller', async () => {
    const cards = await call(setup(jest.fn().mockImplementation(async () => new Response(body))), 'officer')
    expect(cards[0].href).toBe('/officer/apps/shrimp-farm/ponds')
  })

  test('caches for 15 seconds per app, path, HTX and role', async () => {
    const fetchImpl = jest.fn().mockImplementation(async () => new Response(body))
    const fetch = setup(fetchImpl)
    await call(fetch)
    time += 14_999
    await call(fetch)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    await call(fetch, 'officer')
    await call(fetch, 'manager', 'TC')
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    time += 15_001
    await call(fetch)
    expect(fetchImpl).toHaveBeenCalledTimes(4)
  })

  test('a failure is empty, logged once and remembered for 5 seconds', async () => {
    const fetchImpl = jest.fn().mockRejectedValueOnce(new Error('down')).mockImplementation(async () => new Response(body))
    const fetch = setup(fetchImpl)
    expect(await call(fetch)).toEqual([])
    expect(logError).toHaveBeenCalledTimes(1)
    time += 4_999
    expect(await call(fetch)).toEqual([])
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    time += 2
    expect(await call(fetch)).toHaveLength(1)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  test('times out at 1.5 seconds', async () => {
    jest.useFakeTimers()
    try {
      const fetchImpl = jest.fn().mockImplementation(
        (_url: string, init: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))),
      )
      const pending = call(setup(fetchImpl))
      await jest.advanceTimersByTimeAsync(1499)
      expect(logError).not.toHaveBeenCalled()
      await jest.advanceTimersByTimeAsync(2)
      expect(await pending).toEqual([])
      expect(logError).toHaveBeenCalledTimes(1)
    } finally {
      jest.useRealTimers()
    }
  })

  test.each([[404], [403], [500], [204]])('ignores status %i', async status => {
    const fetchImpl = jest.fn().mockResolvedValue(new Response(status === 204 ? null : body, { status }))
    expect(await call(setup(fetchImpl))).toEqual([])
  })

  test('ignores a body over 64 KB, even when it lies about its length', async () => {
    const big = JSON.stringify({ cards: [card({ label_vi: 'ok' })], pad: 'x'.repeat(70_000) })
    expect(await call(setup(jest.fn().mockResolvedValue(new Response(big))))).toEqual([])
  })

  test.each([['<html>'], ['{"cards":'], ['null'], ['{"cards":"x"}']])('ignores a body that is not usable: %s', async text => {
    expect(await call(setup(jest.fn().mockResolvedValue(new Response(text))))).toEqual([])
    expect(logError).toHaveBeenCalledTimes(1)
  })

  test('a token error is a failure, not a throw', async () => {
    const fetcher = createCardFetcher({ getToken: async () => { throw new Error('no session') }, fetchImpl: jest.fn() as unknown as typeof fetch, now: () => 0 })
    expect(await call(fetcher)).toEqual([])
  })
})

describe('loadAppCards', () => {
  const cardOf = (appId: string, label: string): AppCard => ({ appId, appName: appId, label, value: '1', status: 'ok' })
  let logError: jest.SpyInstance
  beforeEach(() => {
    logError = jest.spyOn(logger, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => logError.mockRestore())

  test('asks the repository for the apps enabled for the cooperative and calls each one declaring a board for the role', async () => {
    const list = jest.fn().mockResolvedValue([withBoard()])
    const fetchCards = jest.fn().mockResolvedValue([cardOf('shrimp-farm', 'A')])
    const cards = await loadAppCards({ list }, 'manager', 'ST', fetchCards)
    expect(cards).toEqual([cardOf('shrimp-farm', 'A')])
    expect(list).toHaveBeenCalledWith('ST')
    expect(fetchCards).toHaveBeenCalledWith(expect.objectContaining({ id: 'shrimp-farm' }), '/dashboards/tank-overview', 'manager', 'ST')
  })

  test('nothing is fetched for a role the board is not declared for, an app without a board, or no HTX', async () => {
    const fetchCards = jest.fn().mockResolvedValue([cardOf('x', 'A')])
    expect(await loadAppCards({ list: async () => [withBoard()] }, 'farmer', 'ST', fetchCards)).toEqual([])
    expect(await loadAppCards({ list: async () => [base, withBoard({ id: 'b', dashboards: [] }), withBoard({ id: 'c', dashboards: undefined })] }, 'manager', 'ST', fetchCards)).toEqual([])
    const list = jest.fn()
    expect(await loadAppCards({ list }, 'manager', '', fetchCards)).toEqual([])
    expect(list).not.toHaveBeenCalled()
    expect(fetchCards).not.toHaveBeenCalled()
  })

  test.each([[null], ['x'], [{}], [[null, 1, 'x', { path: 3, roles: ['manager'] }, { path: '/a/../b', roles: ['manager'] }, { path: '//e', roles: ['manager'] }, { path: '/a', roles: 'manager' }]]])(
    'a malformed dashboards declaration %j fetches nothing',
    dashboards => {
      const fetchCards = jest.fn().mockResolvedValue([])
      return loadAppCards({ list: async () => [withBoard({ dashboards: dashboards as never })] }, 'manager', 'ST', fetchCards).then(cards => {
        expect(cards).toEqual([])
        expect(fetchCards).not.toHaveBeenCalled()
      })
    },
  )

  test.each([['/dashboards/tank-overview/'], ['/']])('a manifest path %s that the schema allows is called', async path => {
    const fetchCards = jest.fn().mockResolvedValue([])
    await loadAppCards({ list: async () => [withBoard({ dashboards: [{ id: 'x', path, roles: ['manager'] }] })] }, 'manager', 'ST', fetchCards)
    expect(fetchCards).toHaveBeenCalledWith(expect.anything(), path, 'manager', 'ST')
  })

  test('a declared dashboard skipped for its path is logged once', async () => {
    await loadAppCards({ list: async () => [withBoard({ dashboards: [{ id: 'x', path: '/Bad Path', roles: ['manager'] }, { id: 'y', path: '/bad', roles: ['officer'] }] })] }, 'manager', 'ST', jest.fn())
    expect(logError).toHaveBeenCalledTimes(1)
    expect(logError).toHaveBeenCalledWith('Mini-app dashboard skipped: bad path', expect.objectContaining({ appId: 'shrimp-farm' }))
  })

  test('apps merged into the core are skipped unless labs is on', async () => {
    const hidden = withBoard({ id: 'htx-dashboard' })
    const fetchCards = jest.fn().mockResolvedValue([cardOf('htx-dashboard', 'A')])
    expect(await loadAppCards({ list: async () => [hidden] }, 'manager', 'TC', fetchCards, false)).toEqual([])
    expect(await loadAppCards({ list: async () => [hidden] }, 'manager', 'TC', fetchCards, true)).toHaveLength(1)
  })

  test('cards of several apps keep the order of the apps; a failing app only loses its own', async () => {
    const apps = [withBoard({ id: 'a' }), withBoard({ id: 'b' }), withBoard({ id: 'c' })]
    const fetchCards = jest.fn().mockImplementation(async (app: InstalledApp) => {
      if (app.id === 'b') throw new Error('boom')
      return [cardOf(app.id, app.id)]
    })
    const cards = await loadAppCards({ list: async () => apps }, 'manager', 'ST', fetchCards)
    expect(cards.map(item => item.appId)).toEqual(['a', 'c'])
    expect(logError).toHaveBeenCalledTimes(1)
  })

  test('a repository error gives no card and does not throw', async () => {
    expect(await loadAppCards({ list: jest.fn().mockRejectedValue(new Error('db down')) }, 'manager', 'ST', jest.fn())).toEqual([])
    expect(logError).toHaveBeenCalledWith('Mini-app dashboards unavailable', expect.anything())
  })

  test('apps are called together, so a slow app costs the timeout once', async () => {
    let running = 0
    let most = 0
    const fetchCards = jest.fn().mockImplementation(async () => {
      most = Math.max(most, ++running)
      await new Promise(resolve => setTimeout(resolve, 5))
      running--
      return []
    })
    await loadAppCards({ list: async () => [withBoard({ id: 'a' }), withBoard({ id: 'b' })] }, 'manager', 'ST', fetchCards)
    expect(most).toBe(2)
  })
})
