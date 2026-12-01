// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// The fifth industry on the same core (spec docs/specs/2026-12-01-v2-phase4-sectors-and-sdk-design.md, section 4.7), on the rice
// cooperative MX: its accounts see no tea; plot R3 shows its rotation with pond A1; the schedule of R2 in season DX2627 shows the tillering
// stage tomorrow; an AWD reading for R1 today is accepted and a second one for the same plot and day is refused. The read steps run on a
// desktop (1280x800) and on a phone (390x844, the menu opened with "Mở menu" below 1024 px); the writes run once, on the desktop. After
// `npm run seed`, `make platform-up` (the realm import has the _mx users), `make web-up` and `bash platform/demo/seed-rice.sh` (adds MX,
// installs rice-coop for MX, seeds plots, seasons, readings, inputs and a lot; it leaves no reading for today):
//   E2E_CORE=1 E2E_RICE_COOP=installed E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/story/rice-coop.spec.ts --project=chromium --no-deps
// The spec never installs or removes the app. The reading for R1 today is written once, so a second run needs a fresh seed (the CI job has one).
import { expect, Browser, BrowserContext, BrowserContextOptions, FrameLocator, Locator, Page } from '@playwright/test'
import { test } from '../helpers/network-changed'
import { DEMO_PASSWORD, keycloakLogin } from '../helpers/keycloak-login'
import { appFrame, expectNoOverflow } from '../helpers/app-kit'

test.skip(!process.env.E2E_CORE || process.env.E2E_RICE_COOP !== 'installed', 'Needs the real stack, the seed and the installed app: set E2E_CORE=1 and E2E_RICE_COOP=installed')

const APP_NAME = 'Lúa gạo'
const BASE = '/manager/apps/rice-coop'
const NO_TEA = /chè/i
const DESKTOP = { width: 1280, height: 800 }
const PHONE = { width: 390, height: 844 }

// The app's own entries (a core entry of the same label, such as a shell page, never matches).
const menuLink = (page: Page, label: string) => page.locator('nav a[href*="/apps/rice-coop/"]', { hasText: label })
const sidebar = (page: Page) => page.getByTestId('sidebar')
const isPhone = (page: Page) => (page.viewportSize()?.width ?? DESKTOP.width) < 1024

/**
 * Opens the menu on a phone. Below 1024 px the sidebar is only translated off-screen, so it counts as "visible" to Playwright: the test
 * is whether the link is inside the viewport, and the menu button is pressed when it is not. On a desktop the sidebar is always there.
 */
async function openMenu(page: Page): Promise<void> {
  if (!isPhone(page)) return
  const link = menuLink(page, 'Thửa ruộng').first()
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
 * Clicks a submit button inside the app iframe and waits until both the POST to `/apps/rice-coop<path>` and the resulting frame
 * document (a direct 4xx page, or the GET after a 303) have loaded; without this an assertion on the same heading would resolve
 * against the page from before the submit.
 */
async function submitForm(page: Page, path: string, submit: Locator): Promise<void> {
  const handle = await page.locator(`iframe[title="${APP_NAME}"]`).elementHandle()
  const frame = await handle?.contentFrame()
  expect(frame, 'rice-coop iframe must be attached').toBeTruthy()
  const postDone = page.waitForResponse(
    res => res.request().method() === 'POST' && new URL(res.url()).pathname === `/apps/rice-coop${path}`,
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

/** The row of the table whose cell `label` starts with `text` as a whole word (the code cell of an office role also holds the "Sửa" link, so R1 never matches R10 but "R1 Sửa" does). */
const rowOf = (app: FrameLocator, label: string, text: string): Locator =>
  app.locator('tbody tr').filter({ has: app.locator(`td[data-label="${label}"]`, { hasText: new RegExp(`^\\s*${text}(\\s|$)`) }) })

/** The Vietnam calendar day `offset` days from today as the page writes it (dd/mm/yyyy) and as the form does (yyyy-mm-dd). */
function vietnamDay(offset: number): { iso: string; vi: string } {
  const base = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
  const moved = new Date(`${base}T12:00:00Z`)
  moved.setUTCDate(moved.getUTCDate() + offset)
  const iso = moved.toISOString().slice(0, 10)
  return { iso, vi: `${iso.slice(8)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` }
}

test.describe('rice-coop installed for MX', () => {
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

  /** What the manager sees without changing anything: the menus, the card, R3 with its pond, the stage of R2 due tomorrow. */
  async function readSteps(browser: Browser, viewport: { width: number; height: number }) {
    const manager = await newPage(browser, { viewport })
    await keycloakLogin(manager, 'manager_mx', DEMO_PASSWORD, 'manager')
    await openMenu(manager)
    await expect(menuLink(manager, 'Thửa ruộng').first()).toBeVisible()
    await expect(sidebar(manager)).not.toContainText(NO_TEA)
    await expect(sidebar(manager)).toContainText('HTX Lúa Tôm Mỹ Xuyên')
    // The cards are read once on the server and a slow first answer is cached as a failure for 5 s, so reload until they show (bounded).
    const cards = manager.getByTestId('app-cards')
    await expect(async () => {
      await manager.reload()
      await expect(cards).toBeVisible({ timeout: 5_000 })
    }).toPass({ timeout: 45_000 })
    await expect(cards).toContainText('Thửa đang hoạt động')
    await expect(manager.locator('main')).not.toContainText(NO_TEA)
    await expectNoOverflow(manager)

    await goTo(manager, 'Thửa ruộng', '/plots')
    const app = appFrame(manager, APP_NAME)
    await expect(app.getByRole('heading', { name: 'Thửa ruộng', level: 1, exact: true })).toBeVisible()
    await expect(rowOf(app, 'Mã thửa', 'R3')).toHaveCount(1)
    await expect(rowOf(app, 'Mã thửa', 'R3')).toContainText('Luân canh với ao A1')
    await expect(rowOf(app, 'Mã thửa', 'R1')).toHaveCount(1)
    await expect(rowOf(app, 'Mã thửa', 'R1')).not.toContainText('Luân canh với ao')
    await expectNoOverflow(manager, APP_NAME)

    await goTo(manager, 'Lịch thời vụ', '/seasons')
    await app.getByRole('link', { name: 'DX2627', exact: true }).click()
    await expect(app.getByRole('heading', { name: /^Vụ DX2627/, level: 1 })).toBeVisible()
    const stages = app.getByRole('heading', { name: /^Thửa R2/, level: 2 }).locator('xpath=following-sibling::table[1]')
    const tillering = stages.locator('tbody tr').filter({ has: app.locator('td[data-label="Mốc"]', { hasText: /^\s*Đẻ nhánh\s*$/ }) })
    await expect(tillering, 'R2 was sown 19 days ago: tillering (day 20) is tomorrow').toHaveCount(1)
    await expect(tillering.locator('td[data-label="Dự kiến"]')).toContainText(vietnamDay(1).vi)
    await expect(tillering.locator('td[data-label="Đã làm"]')).toContainText('Chưa')
    await expectNoOverflow(manager, APP_NAME)
  }

  test('desktop: the manager sees the rice menus and the card, R3 with its pond and the tillering stage of R2 due tomorrow', async ({ browser }) => {
    await readSteps(browser, DESKTOP)
  })

  test('phone: the same, with the menu opened by "Mở menu"', async ({ browser }) => {
    await readSteps(browser, PHONE)
  })

  test('desktop: an AWD reading for R1 today is accepted and a second one for the same plot and day is refused', async ({ browser }) => {
    const manager = await newPage(browser, { viewport: DESKTOP })
    await keycloakLogin(manager, 'manager_mx', DEMO_PASSWORD, 'manager')
    await goTo(manager, 'Mực nước AWD', '/water')
    const app = appFrame(manager, APP_NAME)
    const today = vietnamDay(0)
    const heading = app.getByRole('heading', { name: 'Mực nước AWD', level: 1, exact: true })
    await expect(heading).toBeVisible()
    const todayRows = app.locator('tbody tr').filter({ has: app.locator('td[data-label="Ngày đo"]', { hasText: today.vi }) })
    await expect(todayRows, 'the seed leaves no reading for today').toHaveCount(0)

    await app.locator('select[name=plot_code]').selectOption('R1')
    await app.locator('input[name=level_cm]').fill('-10')
    await submitForm(manager, '/water', app.getByRole('button', { name: 'Ghi số đo', exact: true }))
    await expect(heading).toBeVisible()
    expect(await alertOf(app)).toBe('')
    await expect(todayRows).toHaveCount(1)
    await expect(todayRows.first()).toContainText('R1')
    await expect(todayRows.first().locator('td[data-label="Mực nước (cm)"]')).toContainText('-10')

    await app.locator('select[name=plot_code]').selectOption('R1')
    await app.locator('input[name=level_cm]').fill('-12')
    await submitForm(manager, '/water', app.getByRole('button', { name: 'Ghi số đo', exact: true }))
    await expect(heading).toBeVisible()
    expect(await alertOf(app)).toContain('đã có số đo')
    await expect(todayRows).toHaveCount(1) // the second reading was not stored
    await expectNoOverflow(manager, APP_NAME)
  })

  test('the manager of TC does not see the rice app', async ({ browser }) => {
    const manager = await newPage(browser, { viewport: DESKTOP })
    await keycloakLogin(manager, 'manager_tc', DEMO_PASSWORD, 'manager')
    await expect(manager.locator('nav a').first()).toBeVisible()
    await expect(manager.locator('nav a', { hasText: 'Mực nước AWD' })).toHaveCount(0) // rice-coop is enabled for MX only
  })
})
