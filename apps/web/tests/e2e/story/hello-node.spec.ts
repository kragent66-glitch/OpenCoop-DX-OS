// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// The user-mode half of the plugin acceptance (spec docs/specs/2026-11-30-v2-phase0-plugin-protocol-design.md §7): the manager of TC opens
// Bể mẫu inside the web shell and registers tank T2 with the form. The plugin forwards the manager's own token to the core (the bash smoke
// cannot: the core takes a forwarded user token only from the web's client), so the tank landing in the list proves the whole path: shell,
// gateway, plugin, core in user mode, and the audit event the plugin writes for it. After `make platform-smoke` (smoke_ users), `make web-up`
// and `./dxos install miniapps/hello-node`:
//   E2E_CORE=1 E2E_HELLO_NODE=installed E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/story/hello-node.spec.ts --project=chromium --no-deps
// The spec never installs or removes the app: CI and the operator run ./dxos around it. Registering T2 again is an update, so it can be re-run.
import { test, expect, Browser, BrowserContext, BrowserContextOptions, Page } from '@playwright/test'
import { SMOKE_PASSWORD, keycloakLogin } from '../helpers/keycloak-login'
import { appFrame, expectNoOverflow } from '../helpers/app-kit'

test.skip(!process.env.E2E_CORE || process.env.E2E_HELLO_NODE !== 'installed', 'Needs the real stack and the installed app: set E2E_CORE=1 and E2E_HELLO_NODE=installed')

const APP_NAME = 'Xin chào (Node.js)'
const MENU_ITEM = 'Bể mẫu'
const BASE = '/manager/apps/hello-node'

const menuLink = (page: Page, label: string) => page.locator('nav a', { hasText: label })

test.describe('hello-node installed', () => {
  test.describe.configure({ retries: 0, mode: 'serial', timeout: 120_000 })
  test.use({ actionTimeout: 15_000 })

  const contexts: BrowserContext[] = []
  const newPage = async (browser: Browser, options: BrowserContextOptions) => {
    const context = await browser.newContext(options)
    contexts.push(context)
    return context.newPage()
  }
  test.afterEach(async () => {
    await Promise.all(contexts.splice(0).map(context => context.close()))
  })

  test('the manager registers a tank and sees it listed, with no error on the page', async ({ browser }) => {
    const manager = await newPage(browser, { viewport: { width: 1280, height: 800 } })
    await keycloakLogin(manager, 'smoke_manager_tc', SMOKE_PASSWORD, 'manager')
    await menuLink(manager, MENU_ITEM).first().click()
    await manager.waitForURL(`**${BASE}/tanks`)
    const app = appFrame(manager, APP_NAME)
    await expect(app.getByRole('heading', { name: 'Bể mẫu của HTX TC', level: 1 })).toBeVisible()
    await expect(app.locator('.error')).toHaveCount(0)

    await app.locator('input[name=code]').fill('T2')
    await app.locator('input[name=name]').fill('Bể số hai')
    await app.getByRole('button', { name: 'Đăng ký bể' }).click()
    // The 303 lands on the list again; the row comes from the core, so the assertion retries until the frame has reloaded.
    const row = app.locator('tbody tr', { hasText: 'T2' })
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('Bể số hai')
    await expect(app.locator('.error')).toHaveCount(0)
    await expectNoOverflow(manager, APP_NAME)
  })

  test('the code of a tank must be a plain code: the form says so and nothing is registered', async ({ browser }) => {
    const manager = await newPage(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    await keycloakLogin(manager, 'smoke_manager_tc', SMOKE_PASSWORD, 'manager')
    await manager.goto(`${BASE}/tanks`)
    const app = appFrame(manager, APP_NAME)
    await expect(app.getByRole('heading', { name: 'Bể mẫu của HTX TC', level: 1 })).toBeVisible()
    await app.locator('input[name=code]').fill('bad code')
    await app.locator('input[name=name]').fill('Không hợp lệ')
    await app.getByRole('button', { name: 'Đăng ký bể' }).click()
    // The browser refuses the pattern before anything is sent: still on the form, no row for the bad code.
    await expect(app.locator('tbody tr', { hasText: 'Không hợp lệ' })).toHaveCount(0)
    await expect(app.locator('input[name=code]')).toHaveValue('bad code')
    await expectNoOverflow(manager, APP_NAME)
  })

  test('the officer and the farmer get no Bể mẫu entry', async ({ browser }) => {
    for (const [user, role] of [['smoke_officer_tc', 'officer'], ['smoke_farmer_tc', 'farmer']] as const) {
      const page = await newPage(browser, { viewport: { width: 1280, height: 800 } })
      await keycloakLogin(page, user, SMOKE_PASSWORD, role)
      await expect(page.locator('nav').first()).toBeVisible()
      await expect(menuLink(page, MENU_ITEM)).toHaveCount(0)
    }
  })
})
