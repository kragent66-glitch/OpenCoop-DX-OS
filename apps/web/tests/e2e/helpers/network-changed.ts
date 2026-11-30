// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Chromium aborts in-flight requests with net::ERR_NETWORK_CHANGED when a host network interface changes, which happens on a
// CI runner when Docker starts or stops a container. A mini-app frame whose document request was aborted stays empty, so the
// next assertion times out. This heals only that failure: the document is loaded again, once per frame and URL.
import { test as base, Frame, Page, Request } from '@playwright/test'

type RequestLike = Pick<Request, 'isNavigationRequest' | 'method' | 'url' | 'failure'>

const NETWORK_CHANGED = /ERR_NETWORK_CHANGED/

/**
 * Whether a failed request is a document load that is safe to repeat. Only GET navigations qualify, so a POST (a form submit
 * that may have reached the server) is never sent twice; the main frame and child frames are treated alike. `errorMatcher`
 * is injectable because Playwright's `route.abort()` cannot produce this error code.
 */
export function shouldReload(request: RequestLike, retriedUrls: ReadonlySet<string>, errorMatcher: RegExp = NETWORK_CHANGED): boolean {
  return (
    request.isNavigationRequest() &&
    request.method() === 'GET' &&
    errorMatcher.test(request.failure()?.errorText ?? '') &&
    !retriedUrls.has(request.url())
  )
}

export function reloadFramesOnNetworkChanged(page: Page, errorMatcher: RegExp = NETWORK_CHANGED): void {
  const retried = new WeakMap<Frame, Set<string>>()
  page.on('requestfailed', request => {
    const frame = request.frame()
    const urls = retried.get(frame) ?? new Set<string>()
    if (!shouldReload(request, urls, errorMatcher)) return
    urls.add(request.url())
    retried.set(frame, urls)
    console.warn(`[e2e] ${request.failure()?.errorText} on ${request.url()}: loading the frame again`)
    frame.goto(request.url()).catch(error => console.warn(`[e2e] reload of ${request.url()} failed: ${String(error).split('\n')[0]}`))
  })
}

/** `test` of the stories: every context of the worker (the `page` fixture and `browser.newContext()`) heals ERR_NETWORK_CHANGED. */
export const test = base.extend<object, { browser: import('@playwright/test').Browser }>({
  browser: [
    async ({ browser }, use) => {
      const newContext = browser.newContext.bind(browser)
      browser.newContext = async options => {
        const context = await newContext(options)
        context.on('page', reloadFramesOnNetworkChanged)
        return context
      }
      await use(browser)
      browser.newContext = newContext
    },
    { scope: 'worker' },
  ],
})
