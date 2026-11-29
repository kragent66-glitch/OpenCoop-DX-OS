/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

type Rule = { urlPattern: (ctx: { url: URL; sameOrigin: boolean; request: Request }) => boolean; handler: string }

// Capture the options next.config.js hands to next-pwa, without building a service worker.
jest.mock('@ducanh2912/next-pwa', () => ({
  default: (options: unknown) => (config: object) => ({ ...config, pwaOptions: options }),
}))

const nextConfig = require('../../../../next.config.js') as { pwaOptions: { workboxOptions: { runtimeCaching: Rule[] } } }
const rules = nextConfig.pwaOptions.workboxOptions.runtimeCaching
const handlerFor = (href: string, sameOrigin = true, headers: Record<string, string> = {}) =>
  rules.find(rule => rule.urlPattern({ url: new URL(href), sameOrigin, request: new Request(href, { headers }) }))?.handler

describe('service worker runtime caching', () => {
  test('never serves mini-app pages from the cache', () => {
    expect(handlerFor('http://localhost:3000/apps/hello')).toBe('NetworkOnly')
    expect(handlerFor('http://localhost:3000/apps/tea-tour/public/book?x=1')).toBe('NetworkOnly')
  })

  test('keeps the notification stream rule', () => {
    expect(handlerFor('http://localhost:3000/api/notifications/stream')).toBe('NetworkOnly')
  })

  test('never caches same-origin API calls, so none can hold a connection', () => {
    expect(handlerFor('http://localhost:3000/api/auth/session')).toBe('NetworkOnly')
    expect(handlerFor('http://localhost:3000/api/weather?lat=21.6')).toBe('NetworkOnly')
  })

  test('never caches page data requests of the Next.js router', () => {
    expect(handlerFor('http://localhost:3000/manager/dashboard', true, { RSC: '1', 'Next-Router-Prefetch': '1' })).toBe('NetworkOnly')
    expect(handlerFor('http://localhost:3000/manager/dashboard?_rsc=abc12')).toBe('NetworkOnly')
  })

  test('leaves other and cross-origin requests to the default rules', () => {
    expect(handlerFor('http://localhost:3000/manager/apps/hello')).toBeUndefined()
    expect(handlerFor('https://example.com/apps/hello', false)).toBeUndefined()
    expect(handlerFor('https://example.com/api/x', false, { RSC: '1' })).toBeUndefined()
  })
})
