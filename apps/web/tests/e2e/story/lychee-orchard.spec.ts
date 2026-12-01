// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// The fourth industry on the same core (spec docs/specs/2026-12-01-v2-phase4-sectors-and-sdk-design.md, section 4.6), on the lychee
// cooperative LN: its accounts see no tea; block B2 is inside its pre-harvest interval, so a lot for B2 is refused with the reason, while a
// lot for B1 is accepted; the open US export batch cannot be closed without an irradiation record and closes once it has one. The read
// steps run on a desktop (1280x800) and on a phone (390x844, the menu opened with "Mở menu" below 1024 px); the writes run once, on the
// desktop. After `npm run seed`, `make platform-up` (the realm import has the _ln users), `make web-up` and
// `bash platform/demo/seed-lychee.sh` (adds LN, installs lychee-orchard for LN, seeds blocks, sprays, lots and the US batch):
//   E2E_CORE=1 E2E_LYCHEE_ORCHARD=installed E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/story/lychee-orchard.spec.ts --project=chromium --no-deps
// The spec never installs or removes the app. The seeded US batch closes once, so a second run needs a fresh seed (the CI job has one).
import { expect, Browser, BrowserContext, BrowserContextOptions, FrameLocator, Locator, Page } from '@playwright/test'
import { test } from '../helpers/network-changed'
import { DEMO_PASSWORD, keycloakLogin } from '../helpers/keycloak-login'
import { appFrame, expectNoOverflow } from '../helpers/app-kit'

test.skip(!process.env.E2E_CORE || process.env.E2E_LYCHEE_ORCHARD !== 'installed', 'Needs the real stack, the seed and the installed app: set E2E_CORE=1 and E2E_LYCHEE_ORCHARD=installed')

const APP_NAME = 'Vải thiều xuất khẩu'
const BASE = '/manager/apps/lychee-orchard'
const NO_TEA = /chè/i
const DESKTOP = { width: 1280, height: 800 }
const PHONE = { width: 390, height: 844 }

// The app's own entries (a core entry of the same label, such as a shell page, never matches).
const menuLink = (page: Page, label: string) => page.locator('nav a[href*="/apps/lychee-orchard/"]', { hasText: label })
const sidebar = (page: Page) => page.getByTestId('sidebar')
const isPhone = (page: Page) => (page.viewportSize()?.width ?? DESKTOP.width) < 1024

/**
 * Opens the menu on a phone. Below 1024 px the sidebar is only translated off-screen, so it counts as "visible" to Playwright: the test
 * is whether the link is inside the viewport, and the menu button is pressed when it is not. On a desktop the sidebar is always there.
 */
async function openMenu(page: Page): Promise<void> {
  if (!isPhone(page)) return
  const link = menuLink(page, 'Khối vườn').first()
  if (!(await link.isVisible()) || !(await link.evaluate(el => el.getBoundingClientRect().left >= 0))) {
    await page.getByRole('button', { name: 'Mở menu', exact: true }).click()
  }
  await expect(link).toBeVisible()
  await expect(link).toBeInViewport()
}

/** Goes to an entry of the app in the sidebar and waits for its path. */
async function goTo(page: Page, label: string, path: string): Promise<void> {
  await openMenu(page)
  await menuLink(page, label).first().click()
  await page.waitForURL(`**${BASE}${path}`)
}

/**
 * Clicks a submit button inside the app iframe and waits until both the POST to `/apps/lychee-orchard<path>` and the resulting frame
 * document (a direct 4xx page, or the GET after a 303) have loaded; without this an assertion on the same heading would resolve
 * against the page from before the submit.
 */
async function submitForm(page: Page, path: string, submit: Locator): Promise<void> {
  const handle = await page.locator(`iframe[title="${APP_NAME}"]`).elementHandle()
  const frame = await handle?.contentFrame()
  expect(frame, 'lychee-orchard iframe must be attached').toBeTruthy()
  const postDone = page.waitForResponse(
    res => res.request().method() === 'POST' && new URL(res.url()).pathname === `/apps/lychee-orchard${path}`,
  )
  const navigated = page.waitForEvent('framenavigated', candidate => candidate === frame && !candidate.url().startsWith('chrome-error://'))
  await Promise.all([postDone, navigated, submit.click()])
  await frame!.waitForLoadState('load')
}

/** The text of the page's alert (`<p class="error" role="alert">`), or '' when there is none. */
async function alertOf(app: FrameLocator): Promise<string> {
  const alert = app.locator('p.error[role=alert]')
  return (await alert.count()) > 0 ? (await alert.first().innerText()).trim() : ''
}

/** The row of the table whose cell `label` holds exactly `text`. */
const rowOf = (app: FrameLocator, label: string, text: string): Locator =>
  app.locator('tbody tr').filter({ has: app.locator(`td[data-label="${label}"]`, { hasText: new RegExp(`^\\s*${text}\\s*$`) }) })

/** The Vietnam calendar day: the form's date inputs are in it, the runner's clock is UTC. */
const vietnamToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })

/** Records a lot of `kg` for `block` on the lots page (the date input keeps its default, today); returns the page's alert text, or ''. */
async function recordLot(page: Page, app: FrameLocator, block: string, kg: string): Promise<string> {
  await expect(app.getByRole('heading', { name: 'Lô thu hoạch', level: 1, exact: true })).toBeVisible()
  await app.locator('select[name=block_code]').selectOption(block)
  await app.locator('input[name=quantity_kg]').fill(kg)
  await submitForm(page, '/lots', app.getByRole('button', { name: 'Ghi lô', exact: true }))
  await expect(app.getByRole('heading', { name: 'Lô thu hoạch', level: 1, exact: true })).toBeVisible()
  return alertOf(app)
}

/** Opens the open US batch of the seed from the list of export batches. */
async function openUsBatch(page: Page, app: FrameLocator): Promise<string> {
  await goTo(page, 'Lô xuất khẩu', '/batches')
  await expect(app.getByRole('heading', { name: 'Lô xuất khẩu', level: 1, exact: true })).toBeVisible()
  const row = rowOf(app, 'Thị trường', 'US').filter({ has: app.locator('td[data-label="Trạng thái"]', { hasText: 'Đang mở' }) })
  await expect(row, 'the seed makes one open US batch').toHaveCount(1)
  const code = (await row.locator('td[data-label="Mã lô"]').innerText()).trim()
  expect(code).toMatch(/^LN-XK-\d{8}-\d+$/)
  await row.getByRole('link', { name: code, exact: true }).click()
  await expect(app.getByRole('heading', { name: `Lô xuất khẩu ${code}`, level: 1, exact: true })).toBeVisible()
  return code
}

test.describe('lychee-orchard installed for LN', () => {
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

  /** What the manager sees without changing anything: the menus, the card, block B2 in its interval, a lot refused, the US batch not closable. */
  async function readSteps(browser: Browser, viewport: { width: number; height: number }) {
    const manager = await newPage(browser, { viewport })
    await keycloakLogin(manager, 'manager_ln', DEMO_PASSWORD, 'manager')
    await openMenu(manager)
    await expect(menuLink(manager, 'Khối vườn').first()).toBeVisible()
    await expect(sidebar(manager)).not.toContainText(NO_TEA)
    await expect(sidebar(manager)).toContainText('HTX Vải thiều Lục Ngạn')
    // The cards are read once on the server and a slow first answer is cached as a failure for 5 s, so reload until they show (bounded).
    const cards = manager.getByTestId('app-cards')
    await expect(async () => {
      await manager.reload()
      await expect(cards).toBeVisible({ timeout: 5_000 })
    }).toPass({ timeout: 45_000 })
    await expect(cards).toContainText('Khối đang hoạt động')
    await expect(manager.locator('main')).not.toContainText(NO_TEA)
    await expectNoOverflow(manager)

    await goTo(manager, 'Khối vườn', '/blocks')
    const app = appFrame(manager, APP_NAME)
    await expect(app.getByRole('heading', { name: 'Khối vườn', level: 1, exact: true })).toBeVisible()
    await expect(rowOf(app, 'Mã khối', 'B2')).toContainText('còn cách ly')
    await expect(rowOf(app, 'Mã khối', 'B1')).not.toContainText('còn cách ly')
    await expectNoOverflow(manager, APP_NAME)

    await goTo(manager, 'Lô thu hoạch', '/lots')
    const refused = await recordLot(manager, app, 'B2', '120')
    expect(refused).toContain('Khối B2 còn trong thời gian cách ly')
    await expect(app.locator('td[data-label="Khối"]', { hasText: /^\s*B2\s*$/ })).toHaveCount(0) // nothing was stored for B2
    await expectNoOverflow(manager, APP_NAME)

    const batch = await openUsBatch(manager, app)
    await expect(app.locator('.notice', { hasText: 'Chưa có hồ sơ chiếu xạ' })).toBeVisible()
    await submitForm(manager, `/batches/${batch}/close`, app.getByRole('button', { name: 'Đóng lô xuất khẩu', exact: true }))
    expect(await alertOf(app)).toContain('cần đủ hồ sơ chiếu xạ')
    await expect(app.locator('.pill', { hasText: 'Đang mở' })).toBeVisible()
    await expectNoOverflow(manager, APP_NAME)
  }

  test('desktop: the manager sees the orchard menus and the card, B2 in its interval, a lot for B2 refused and the US batch not closable', async ({ browser }) => {
    await readSteps(browser, DESKTOP)
  })

  test('phone: the same, with the menu opened by "Mở menu"', async ({ browser }) => {
    await readSteps(browser, PHONE)
  })

  test('desktop: a lot for B1 is accepted today, the US batch closes after its irradiation record', async ({ browser }) => {
    const manager = await newPage(browser, { viewport: DESKTOP })
    await keycloakLogin(manager, 'manager_ln', DEMO_PASSWORD, 'manager')
    await goTo(manager, 'Lô thu hoạch', '/lots')
    const app = appFrame(manager, APP_NAME)
    const kg = String(100 + (Date.now() % 600)) // 100 to 699: never the 800 kg of the seeded B1 lot; under 1000, so the page shows it without a thousands separator
    expect(await recordLot(manager, app, 'B1', kg)).toBe('')
    await expect(rowOf(app, 'Số kg', kg).filter({ has: app.locator('td[data-label="Khối"]', { hasText: /^\s*B1\s*$/ }) }).first()).toBeVisible()

    const batch = await openUsBatch(manager, app)
    await app.locator('input[name=facility]').fill('Cơ sở chiếu xạ Gia Lâm')
    await app.locator('input[name=irradiated_on]').fill(vietnamToday())
    await app.locator('input[name=dose_kgy]').fill('0.4')
    await app.locator('input[name=cert_no]').fill('CX-2026-0001')
    await submitForm(manager, `/batches/${batch}/irradiation`, app.getByRole('button', { name: 'Lưu hồ sơ chiếu xạ', exact: true }))
    await expect(app.getByText('Cơ sở chiếu xạ Gia Lâm')).toBeVisible()
    expect(await alertOf(app)).toBe('')

    await submitForm(manager, `/batches/${batch}/close`, app.getByRole('button', { name: 'Đóng lô xuất khẩu', exact: true }))
    expect(await alertOf(app)).toBe('')
    await expect(app.locator('.pill', { hasText: 'Đã đóng' })).toBeVisible()
    await expectNoOverflow(manager, APP_NAME)
  })

  test('the manager of TC does not see the lychee app', async ({ browser }) => {
    const manager = await newPage(browser, { viewport: DESKTOP })
    await keycloakLogin(manager, 'manager_tc', DEMO_PASSWORD, 'manager')
    await expect(manager.locator('nav a').first()).toBeVisible()
    await expect(manager.locator('nav a', { hasText: 'Khối vườn' })).toHaveCount(0) // lychee-orchard is enabled for LN only
  })
})
