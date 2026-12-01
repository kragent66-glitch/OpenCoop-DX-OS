// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// The third industry on the same core (spec docs/specs/2026-11-30-dragon-fruit-plugin-design.md, section 5), on the dragon fruit
// cooperative BT: its accounts see no tea, the multi-market PHI gate takes orchard A's fruit for VN and refuses it for EU, the PUC & PHC
// gate refuses a CN lot holding orchard C's fruit and names orchard C, and a CN lot of orchard B gets a public trace page with a whole
// audit chain and no person or price. After `npm run seed` (it creates BT), `make platform-up` (the realm import has the _bt users),
// `make web-up` and `bash platform/demo/seed-dragon-fruit.sh` (installs dragon-fruit for BT, seeds orchards, codes and the spray):
//   E2E_CORE=1 E2E_DRAGON_FRUIT=installed E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/story/dragon-fruit.spec.ts --project=chromium --no-deps
// The spec never installs or removes the app. Each run adds tickets, batches and a lot of its own, so a re-run still proves the gates.
import { expect, Browser, BrowserContext, BrowserContextOptions, FrameLocator, Locator, Page } from '@playwright/test'
import { test } from '../helpers/network-changed'
import { DEMO_PASSWORD, keycloakLogin } from '../helpers/keycloak-login'
import { appFrame, expectNoOverflow } from '../helpers/app-kit'

test.skip(!process.env.E2E_CORE || process.env.E2E_DRAGON_FRUIT !== 'installed', 'Needs the real stack, the seed and the installed app: set E2E_CORE=1 and E2E_DRAGON_FRUIT=installed')

const APP_NAME = 'HTX Thanh long'
const BASE = '/manager/apps/dragon-fruit'
const NO_TEA = /chè/i

// The app's own entries (a core entry of the same label, such as a shell page, never matches).
const menuLink = (page: Page, label: string) => page.locator('nav a[href*="/apps/dragon-fruit/"]', { hasText: label })
const sidebar = (page: Page) => page.getByTestId('sidebar')

/**
 * Clicks a submit button inside the app iframe and waits until both the POST to `/apps/dragon-fruit<path>` and the
 * resulting frame document commit (either a direct 4xx HTML response or the GET after a 303 redirect) have finished
 * loading. Without this, an assertion on the same page heading resolves against the pre-submit DOM before the POST answers.
 */
async function submitForm(page: Page, path: string, submit: Locator): Promise<void> {
  const handle = await page.locator(`iframe[title="${APP_NAME}"]`).elementHandle()
  const frame = await handle?.contentFrame()
  expect(frame, 'dragon-fruit iframe must be attached').toBeTruthy()
  const postDone = page.waitForResponse(
    res => res.request().method() === 'POST' && new URL(res.url()).pathname === `/apps/dragon-fruit${path}`,
  )
  const navigated = page.waitForEvent(
    'framenavigated',
    candidate => candidate === frame && !candidate.url().startsWith('chrome-error://'),
  )
  await Promise.all([postDone, navigated, submit.click()])
  await frame!.waitForLoadState('load')
}

/** Weighs 250 kg of grade G1 of an orchard for a market on the intake page; returns the page's alert text, or '' when it was saved. */
async function weigh(page: Page, app: FrameLocator, orchard: string, market: string): Promise<string> {
  await expect(app.getByRole('heading', { name: 'Phiếu cân', level: 1, exact: true })).toBeVisible()
  await app.locator('select[name=orchard_code]').selectOption(orchard)
  await app.locator('select[name=market_code]').selectOption(market)
  await app.locator('select[name=grade_code]').selectOption('G1')
  await app.locator('input[name=weight_kg]').fill('250')
  await submitForm(page, '/intake/tickets', app.getByRole('button', { name: 'Kiểm cách ly và lưu phiếu', exact: true }))
  await expect(app.getByRole('heading', { name: 'Phiếu cân', level: 1, exact: true })).toBeVisible()
  const alert = app.locator('p.error')
  return (await alert.count()) > 0 ? (await alert.innerText()).trim() : ''
}

/** Packs every open CN ticket of the orchards into one CN batch and asks for its lot; returns the alert text, or ''. */
async function packAndLot(page: Page, app: FrameLocator, orchards: string[]): Promise<string> {
  await expect(app.getByRole('heading', { name: 'Đóng gói và lô xuất', level: 1, exact: true })).toBeVisible()
  const rows = app.locator('tbody tr').filter({ has: app.locator('td[data-label="Thị trường"]', { hasText: /^\s*CN\s*$/ }) })
  for (const orchard of orchards) {
    const mine = rows.filter({ has: app.locator('td[data-label="Vườn"]', { hasText: new RegExp(`^\\s*${orchard}\\s*$`) }) })
    const count = await mine.count()
    expect(count).toBeGreaterThan(0)
    for (let i = 0; i < count; i++) await mine.nth(i).locator('input[name=ticket]').check()
  }
  await app.locator('select[name=market_code]').selectOption('CN')
  await app.locator('select[name=facility_code]').selectOption('BT-PHC-01')
  await app.locator('input[name=kg_out]').fill('240')
  await app.locator('input[name=box_count]').fill('24')
  await app.locator('input[name=shrinkage_reason]').fill('Thử nghiệm E2E')
  await submitForm(page, '/intake/batches', app.getByRole('button', { name: 'Lưu mẻ đóng gói', exact: true }))
  await expect(app.locator('p.error')).toHaveCount(0)
  // The newest batch is listed first and has no lot yet: ask for its lot.
  await submitForm(page, '/intake/lots', app.getByRole('button', { name: 'Kiểm mã số và tạo lô', exact: true }).first())
  await expect(app.getByRole('heading', { name: 'Đóng gói và lô xuất', level: 1, exact: true })).toBeVisible()
  const alert = app.locator('p.error')
  return (await alert.count()) > 0 ? (await alert.innerText()).trim() : ''
}

test.describe('dragon-fruit installed for BT', () => {
  test.describe.configure({ retries: 0, mode: 'serial', timeout: 240_000 })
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

  test('the accounts of BT see the orchards and no tea, and the manager gets the app cards', async ({ browser }) => {
    const manager = await newPage(browser, { viewport: { width: 1280, height: 800 } })
    await keycloakLogin(manager, 'manager_bt', DEMO_PASSWORD, 'manager')
    await expect(menuLink(manager, 'Vườn thanh long').first()).toBeVisible()
    await expect(sidebar(manager)).not.toContainText(NO_TEA)
    await expect(sidebar(manager)).toContainText('HTX Thanh Long Hàm Thuận Nam')
    const cards = manager.getByTestId('app-cards')
    await expect(async () => {
      await manager.reload()
      await expect(cards).toBeVisible({ timeout: 5_000 })
    }).toPass({ timeout: 45_000 })
    await expect(cards).toContainText('Vườn đang canh tác')
    await expect(manager.locator('main')).not.toContainText(NO_TEA)
    await expectNoOverflow(manager)

    const farmer = await newPage(browser, { viewport: { width: 390, height: 844 } })
    await keycloakLogin(farmer, 'farmer_bt', DEMO_PASSWORD, 'farmer')
    await expect(farmer.getByTestId('bottom-nav')).not.toContainText(NO_TEA)
    await expectNoOverflow(farmer)
  })

  test('orchard A has two open cycles, and the PHI gate takes VN and refuses EU with the days left', async ({ browser }) => {
    const manager = await newPage(browser, { viewport: { width: 1280, height: 800 } })
    await keycloakLogin(manager, 'manager_bt', DEMO_PASSWORD, 'manager')
    await menuLink(manager, 'Vườn thanh long').first().click()
    await manager.waitForURL(`**${BASE}/field/orchards`)
    const app = appFrame(manager, APP_NAME)
    await app.getByRole('link', { name: 'A', exact: true }).click()
    await expect(app.getByRole('heading', { name: /^Vườn A:/, level: 1 })).toBeVisible()
    await expect(app.locator('td[data-label="Loại"]', { hasText: 'Tự nhiên' })).toHaveCount(1)
    await expect(app.locator('td[data-label="Loại"]', { hasText: 'Chong đèn' })).toHaveCount(1)
    await expect(app.locator('span.pill', { hasText: 'Đang ra hoa' })).toHaveCount(2)

    await menuLink(manager, 'Phiếu cân').first().click()
    await manager.waitForURL(`**${BASE}/intake/tickets`)
    expect(await weigh(manager, app, 'A', 'VN')).toBe('')
    const refused = await weigh(manager, app, 'A', 'EU')
    expect(refused).toContain('EU')
    expect(refused).toContain('Anvil 5SC')
    expect(refused).toMatch(/còn \d+ ngày/)
    await expect(app.locator('p.error.gate')).toBeVisible()
  })

  test('a CN lot holding orchard C is blocked by name, and a CN lot of orchard B has a public page without person or price', async ({ browser }) => {
    const manager = await newPage(browser, { viewport: { width: 1280, height: 800 } })
    await keycloakLogin(manager, 'manager_bt', DEMO_PASSWORD, 'manager')
    await menuLink(manager, 'Phiếu cân').first().click()
    await manager.waitForURL(`**${BASE}/intake/tickets`)
    const app = appFrame(manager, APP_NAME)
    expect(await weigh(manager, app, 'B', 'CN')).toBe('')
    expect(await weigh(manager, app, 'C', 'CN')).toBe('') // C was never sprayed: the PHI gate lets it through; its codes stop it later

    await menuLink(manager, 'Đóng gói và lô xuất').first().click()
    await manager.waitForURL(`**${BASE}/intake/lots`)
    const blocked = await packAndLot(manager, app, ['B', 'C'])
    expect(blocked).toContain('vườn C')
    expect(blocked).toContain('không có thị trường CN')
    expect(blocked).not.toContain('vườn B')

    await menuLink(manager, 'Phiếu cân').first().click()
    await manager.waitForURL(`**${BASE}/intake/tickets`)
    expect(await weigh(manager, app, 'B', 'CN')).toBe('')
    await menuLink(manager, 'Đóng gói và lô xuất').first().click()
    await manager.waitForURL(`**${BASE}/intake/lots`)
    expect(await packAndLot(manager, app, ['B'])).toBe('')
    const lot = app.locator('tbody tr').filter({ has: app.locator('td[data-label="Mã lô"]', { hasText: /DF-BT-\d{8}-\d+/ }) }).first()
    const lotCode = (await lot.locator('td[data-label="Mã lô"]').innerText()).trim()
    const href = await lot.getByRole('link', { name: 'Trang công khai', exact: true }).getAttribute('href')
    expect(href).toMatch(/\/apps\/dragon-fruit\/public\/BT\/lot\/[0-9a-f]{32}$/)

    const visitor = await newPage(browser, { viewport: { width: 390, height: 844 } })
    await visitor.goto(href as string)
    await expect(visitor.getByRole('heading', { name: `Truy xuất lô thanh long ${lotCode}`, level: 1, exact: true })).toBeVisible()
    await expect(visitor.getByText('Chuỗi kiểm toán còn nguyên')).toBeVisible()
    await expect(visitor.locator('body')).toContainText('BT-HTN-001')
    for (const secret of ['Quản lý HTX Hàm Thuận Nam', 'Nông dân Hàm Thuận Nam', '31.000', 'đồng']) {
      await expect(visitor.locator('body')).not.toContainText(secret)
    }
    await expectNoOverflow(visitor)
  })

  test('the manager of TC does not see the dragon fruit app', async ({ browser }) => {
    const manager = await newPage(browser, { viewport: { width: 1280, height: 800 } })
    await keycloakLogin(manager, 'manager_tc', DEMO_PASSWORD, 'manager')
    await expect(manager.locator('nav a').first()).toBeVisible()
    await expect(manager.locator('nav a', { hasText: 'Vườn thanh long' })).toHaveCount(0) // dragon-fruit is enabled for BT only
  })
})
