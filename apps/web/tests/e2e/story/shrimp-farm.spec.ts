// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// The user-mode half of the acceptance of phase 1 (spec docs/specs/2026-11-30-v2-phase1-core-shell-design.md §7), on the shrimp cooperative ST:
// the three ST accounts see no tea anywhere (sidebar, bottom navigation, dashboard), a tea page sends the manager to the dashboard, the manager
// runs the whole loop of shrimp-farm (pond, feeding log, harvest lot, the public trace page of the lot), and the tea manager of TC sees the
// menu it always had. After `npm run seed` (it creates ST), `make platform-up` (the realm import has the _st and _tc users), `make web-up`
// and `bash platform/demo/seed-shrimp.sh` (installs shrimp-farm for ST, seeds the ponds, publishes the readings):
//   E2E_CORE=1 E2E_SHRIMP_FARM=installed E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/story/shrimp-farm.spec.ts --project=chromium --no-deps
// The spec never installs or removes the app: CI and the operator run ./dxos around it. It reads nothing another story creates, and each run
// adds a pond with a code of its own, so a re-run on the same stack still proves a new pond, a new lot and a new audit event.
import { expect, Browser, BrowserContext, BrowserContextOptions, FrameLocator, Page } from '@playwright/test'
import { test } from '../helpers/network-changed'
import { DEMO_PASSWORD, keycloakLogin } from '../helpers/keycloak-login'
import { appFrame, expectNoOverflow } from '../helpers/app-kit'

test.skip(!process.env.E2E_CORE || process.env.E2E_SHRIMP_FARM !== 'installed', 'Needs the real stack, the seed and the installed app: set E2E_CORE=1 and E2E_SHRIMP_FARM=installed')

const APP_NAME = 'Nuôi tôm'
const BASE = '/manager/apps/shrimp-farm'
const NO_TEA = /chè/i
const SIDEBAR_LINKS = 'nav[aria-label="Điều hướng chính"] a'

// The labels of the tea manager's menu (the first 24 entries of the sidebar; the entries of installed apps follow them). They are the
// pinned list of src/__tests__/lib/navigation/role-menus.test.ts, copied here because that list is local to the unit test.
const TEA_MANAGER_MENU = [
  'Tổng quan', 'Lịch thu hái', 'Duyệt nhật ký', 'Vùng trồng', 'Danh mục thuốc', 'Giá thu mua', 'Phiếu cân', 'Vật tư', 'Quyết toán',
  'Bán hàng', 'Báo cáo vụ/năm', 'Xưởng sao sấy', 'Chứng nhận', 'Lô hàng', 'Quản lý thành viên', 'Nông hộ', 'Bản đồ đối tác', 'Hồ sơ HTX', 'Bản tin',
  'Thông báo', 'Thông báo Zalo', 'Chatbot', 'Hội thoại khách', 'Việc của tôi', 'Đề xuất AI', 'Kho ứng dụng',
]

const menuLink = (page: Page, label: string) => page.locator('nav a', { hasText: label })
const sidebar = (page: Page) => page.getByTestId('sidebar')
/** The table row whose cell `label` is exactly `code` (not a substring: a rerun must not match an earlier pond). */
const rowOf = (app: FrameLocator, label: string, code: string) =>
  app.locator('tbody tr').filter({ has: app.locator(`td[data-label="${label}"]`, { hasText: new RegExp(`^\\s*${code}\\s*$`) }) })

test.describe('shrimp-farm installed for ST', () => {
  test.describe.configure({ retries: 0, mode: 'serial', timeout: 180_000 })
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

  test('the manager of ST sees no tea, gets the app cards, and a tea page sends them to the dashboard', async ({ browser }) => {
    const manager = await newPage(browser, { viewport: { width: 1280, height: 800 } })
    await keycloakLogin(manager, 'manager_st', DEMO_PASSWORD, 'manager')
    await expect(menuLink(manager, 'Ao nuôi').first()).toBeVisible() // the app menu has loaded: the absences below mean something
    await expect(sidebar(manager)).toContainText('Ao nuôi')
    await expect(sidebar(manager)).not.toContainText(NO_TEA)
    await expect(sidebar(manager)).toContainText('HTX Nuôi Tôm Sóc Trăng')
    // The dashboard is the neutral one: the cards come from the app, and no word of tea is on the page.
    // The cards are read once on the server and a slow first answer is cached as a failure for 5 s, so reload until they show (bounded).
    const cards = manager.getByTestId('app-cards')
    await expect(async () => {
      await manager.reload()
      await expect(cards).toBeVisible({ timeout: 5_000 })
    }).toPass({ timeout: 45_000 })
    await expect(cards).toContainText('Ao đang nuôi')
    await expect(manager.locator('main')).not.toContainText(NO_TEA)
    await expectNoOverflow(manager)

    await manager.goto('/manager/leaf-tickets')
    await manager.waitForURL('**/manager/dashboard')
    await expect(manager.getByTestId('app-cards')).toBeVisible()
  })

  test('the officer and the farmer of ST see Ao nuôi and no tea; the farmer bottom bar has no tea on a phone', async ({ browser }) => {
    const officer = await newPage(browser, { viewport: { width: 1280, height: 800 } })
    await keycloakLogin(officer, 'officer_st', DEMO_PASSWORD, 'officer')
    await expect(sidebar(officer)).toContainText('Ao nuôi')
    await expect(sidebar(officer)).not.toContainText(NO_TEA)
    await expect(officer.locator('main')).not.toContainText(NO_TEA)

    const farmer = await newPage(browser, { viewport: { width: 1280, height: 800 } })
    await keycloakLogin(farmer, 'farmer_st', DEMO_PASSWORD, 'farmer')
    await expect(sidebar(farmer)).toContainText('Ao nuôi')
    await expect(sidebar(farmer)).not.toContainText(NO_TEA)
    await expect(farmer.locator('main')).not.toContainText(NO_TEA)

    // Only the farmer has a bottom bar, and it shows the first four entries (other apps may come before Ao nuôi): so only "no tea" is checked.
    const phone = await newPage(browser, { viewport: { width: 390, height: 844 } })
    await keycloakLogin(phone, 'farmer_st', DEMO_PASSWORD, 'farmer')
    const bottom = phone.getByTestId('bottom-nav')
    await expect(bottom).toBeVisible()
    await expect(bottom).not.toContainText(NO_TEA)
    await expectNoOverflow(phone)
  })

  test('the manager runs the loop: a pond, a feeding line, a lot, and the public trace page says the audit chain is whole', async ({ browser }) => {
    const manager = await newPage(browser, { viewport: { width: 1280, height: 800 } })
    await keycloakLogin(manager, 'manager_st', DEMO_PASSWORD, 'manager')
    // Six digits, always: the code is matched whole, so a rerun never matches the pond of an earlier run.
    const code = `P${String(Date.now() % 1_000_000).padStart(6, '0')}`

    // A seeded pond has readings: its page shows a newest value and a status (seed-shrimp.sh published them just before).
    await menuLink(manager, 'Ao nuôi').first().click()
    await manager.waitForURL(`**${BASE}/ponds`)
    const app = appFrame(manager, APP_NAME)
    await app.getByRole('link', { name: 'A1', exact: true }).click()
    await expect(app.getByRole('heading', { name: /^Ao A1:/, level: 1 })).toBeVisible()
    await expect(app.locator('.pill').first()).toHaveText(/Ổn định|Chú ý|Cảnh báo/)
    await expect(app.locator('td[data-label="Mới nhất"]').first()).toContainText(/\d/)

    // Back through the frame's own link: the sidebar entry points at the URL the shell is already on, so it would not reload the frame.
    await app.getByRole('link', { name: 'Về danh sách ao', exact: true }).click()
    await expect(app.getByRole('heading', { name: 'Ao nuôi', level: 1, exact: true })).toBeVisible()
    await app.locator('input[name=code]').fill(code)
    await app.locator('input[name=name]').fill('Ao thử nghiệm')
    await app.locator('input[name=area_m2]').fill('900')
    await app.getByRole('button', { name: 'Lưu ao', exact: true }).click()
    const pond = rowOf(app, 'Mã ao', code)
    await expect(pond).toHaveCount(1) // the row comes from the plugin's own table after the 303
    await expect(pond).toContainText('Ao thử nghiệm')
    await expect(app.locator('.error')).toHaveCount(0)

    await menuLink(manager, 'Nhật ký cho ăn').first().click()
    await manager.waitForURL(`**${BASE}/feedings`)
    await expect(app.getByRole('heading', { name: 'Nhật ký cho ăn', level: 1, exact: true })).toBeVisible()
    await app.locator('select[name=pond_code]').selectOption(code)
    await app.locator('input[name=feed]').fill('Cám 3 mm')
    await app.locator('input[name=amount_kg]').fill('12.5')
    await app.getByRole('button', { name: 'Ghi nhật ký', exact: true }).click()
    const feeding = rowOf(app, 'Ao', code)
    await expect(feeding).toHaveCount(1)
    await expect(feeding).toContainText('Cám 3 mm')

    await menuLink(manager, 'Thu hoạch').first().click()
    await manager.waitForURL(`**${BASE}/harvests`)
    await expect(app.getByRole('heading', { name: 'Thu hoạch', level: 1, exact: true })).toBeVisible()
    await app.locator('select[name=pond_code]').selectOption(code)
    await app.locator('input[name=weight_kg]').fill('120')
    await app.locator('input[name=size_per_kg]').fill('60')
    await app.getByRole('button', { name: 'Tạo lô', exact: true }).click()
    const lot = rowOf(app, 'Ao', code)
    await expect(lot).toHaveCount(1)
    await expect(lot).toContainText(/ST-\d{8}-\d+/)
    await expect(app.locator('.error')).toHaveCount(0)
    const lotCode = (await lot.locator('td').first().innerText()).trim()
    const href = await lot.getByRole('link', { name: 'Trang công khai', exact: true }).getAttribute('href')
    expect(href).toContain(`/apps/shrimp-farm/public/ST/lot/${lotCode}`)

    // The visitor has no session: the page is public, names no person, and reads the audit chain through the core.
    const visitor = await newPage(browser, { viewport: { width: 1280, height: 800 } })
    await visitor.goto(href as string)
    await expect(visitor.getByRole('heading', { name: `Truy xuất lô ${lotCode}`, level: 1, exact: true })).toBeVisible()
    await expect(visitor.getByText('Chuỗi kiểm toán còn nguyên')).toBeVisible()
    // No person: none of the display names of the three seeded accounts is on the page.
    for (const name of ['Quản lý HTX Sóc Trăng', 'Cán bộ kỹ thuật Sóc Trăng', 'Nông dân Sóc Trăng']) {
      await expect(visitor.locator('body')).not.toContainText(name)
    }
  })

  test('the manager of TC keeps the tea menu, entry by entry, and the tea pages', async ({ browser }) => {
    const manager = await newPage(browser, { viewport: { width: 1280, height: 800 } })
    await keycloakLogin(manager, 'manager_tc', DEMO_PASSWORD, 'manager')
    await expect(manager.locator(SIDEBAR_LINKS).first()).toBeVisible()
    const labels = await manager.locator(`${SIDEBAR_LINKS} > span:nth-child(2)`).allTextContents()
    expect(labels.slice(0, TEA_MANAGER_MENU.length)).toEqual(TEA_MANAGER_MENU)
    await expect(menuLink(manager, 'Ao nuôi')).toHaveCount(0) // shrimp-farm is enabled for ST only

    await manager.goto('/manager/leaf-tickets')
    await expect(manager).toHaveURL(/\/manager\/leaf-tickets$/) // the tea page is still its page
  })
})
