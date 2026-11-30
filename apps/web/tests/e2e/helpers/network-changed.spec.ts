// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Needs no stack: E2E_BASE_URL=http://localhost:1 npx playwright test tests/e2e/helpers/network-changed.spec.ts --project=chromium --no-deps
import { expect, test as base } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { createServer, Server } from 'node:http'
import { test as healing, reloadFramesOnNetworkChanged, shouldReload } from './network-changed'

const request = (over: { nav?: boolean; method?: string; url?: string; error?: string | null } = {}) => ({
  isNavigationRequest: () => over.nav ?? true,
  method: () => over.method ?? 'GET',
  url: () => over.url ?? 'http://x/apps/tea-shop',
  failure: () => (over.error === null ? null : { errorText: over.error ?? 'net::ERR_NETWORK_CHANGED' }),
})

// Playwright pages are event emitters at run time but not in the typings.
const failedListeners = (page: unknown) => (page as EventEmitter).listenerCount('requestfailed')

base.describe('shouldReload', () => {
  base('a GET document aborted by a network change is loaded again', () => {
    expect(shouldReload(request(), new Set())).toBe(true)
  })
  base('other errors, other requests and a missing failure are left alone', () => {
    expect(shouldReload(request({ error: 'net::ERR_CONNECTION_REFUSED' }), new Set())).toBe(false)
    expect(shouldReload(request({ error: null }), new Set())).toBe(false)
    expect(shouldReload(request({ nav: false }), new Set())).toBe(false)
  })
  base('a POST is never sent twice', () => {
    expect(shouldReload(request({ method: 'POST' }), new Set())).toBe(false)
  })
  base('a URL that was already retried is not retried again', () => {
    expect(shouldReload(request(), new Set(['http://x/apps/tea-shop']))).toBe(false)
  })
})

base.describe('reloadFramesOnNetworkChanged', () => {
  let server: Server
  let origin = ''
  let frameHits = 0
  base.beforeAll(async () => {
    server = createServer((req, res) => {
      res.setHeader('content-type', 'text/html')
      if (req.url === '/frame') {
        frameHits += 1
        res.end('<h1>app loaded</h1>')
      } else res.end('<iframe title="app" src="/frame"></iframe>')
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  })
  base.afterAll(() => new Promise(resolve => server.close(resolve)))

  // route.abort() has no networkchanged code, so the test aborts with 'failed' and injects the matcher for it.
  base('a frame whose first load is aborted is loaded again once and then shows its content', async ({ page }) => {
    frameHits = 0
    let aborted = 0
    reloadFramesOnNetworkChanged(page, /ERR_FAILED/)
    await page.route('**/frame', route => (aborted++ < 1 ? route.abort('failed') : route.continue()))
    await page.goto(origin)
    await expect(page.frameLocator('iframe[title="app"]').getByRole('heading', { name: 'app loaded' })).toBeVisible()
    expect(aborted).toBe(2)
    expect(frameHits).toBe(1)
  })

  base('a frame that keeps failing is retried once, not forever', async ({ page }) => {
    let aborted = 0
    reloadFramesOnNetworkChanged(page, /ERR_FAILED/)
    await page.route('**/frame', route => (aborted++, route.abort('failed')))
    await page.goto(origin)
    await page.waitForTimeout(500)
    expect(aborted).toBe(2)
  })

  healing('the shared test attaches the helper to the page fixture and to browser.newContext()', async ({ page, browser }) => {
    expect(failedListeners(page)).toBe(1)
    const context = await browser.newContext()
    const own = await context.newPage()
    expect(failedListeners(own)).toBe(1)
    await context.close()
  })
})
