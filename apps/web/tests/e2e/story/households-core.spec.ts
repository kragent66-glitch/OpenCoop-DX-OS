// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// The shared household page on a cooperative without tea-core (spec docs/specs/2026-12-01-v2-phase4-sectors-and-sdk-design.md §4.1):
// the manager of the ST cooperative opens Nông hộ from the menu, adds a household, edits its address and sees no parcel column; the
// members list of ST has no parcel column; the officer of TC still sees parcels and area on the same page. Each step is checked at
// 1280 × 800 and 390 × 844, in light and dark mode, with no page-level horizontal overflow.
// Needs the real stack and the demo accounts: E2E_CORE=1 E2E_BASE_URL=http://localhost:3000 npx playwright test \
//   tests/e2e/story/households-core.spec.ts --project=chromium --no-deps
import { expect, Browser, BrowserContext, Page } from '@playwright/test'
import { test } from '../helpers/network-changed'
import { DEMO_PASSWORD, keycloakLogin } from '../helpers/keycloak-login'

test.skip(!process.env.E2E_CORE, 'Needs the real stack and the demo accounts: set E2E_CORE=1')

const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'mobile', width: 390, height: 844 },
] as const
const SCHEMES = ['light', 'dark'] as const
const NON_TEA_LEAD = 'Hộ thành viên và liên hệ. Ứng dụng ngành gắn khối vườn, ao, ruộng vào hộ.'

/** The page has no horizontal scroll: the document is no wider than the viewport. */
async function expectNoOverflow(page: Page) {
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)
  expect(fits).toBe(true)
}

/** Below 1024 px the sidebar is off-screen until the top bar's "Mở menu" button opens it; a hidden link is never clicked. */
async function clickMenu(page: Page, label: string) {
  if ((page.viewportSize()?.width ?? 1280) < 1024) await page.getByRole('button', { name: 'Mở menu' }).click()
  const link = page.locator('nav a', { hasText: label }).first()
  await expect(link).toBeVisible()
  await link.click()
}

/** Each run adds a household with a phone of its own, so a repeat run never meets the unique phone of an earlier one. */
const uniquePhone = () => `0908${String(Date.now()).slice(-6)}`

for (const viewport of VIEWPORTS) {
  for (const scheme of SCHEMES) {
    test.describe(`households on ${viewport.name}, ${scheme}`, () => {
      test.describe.configure({ retries: 0, mode: 'serial', timeout: 240_000 })
      test.use({ actionTimeout: 15_000 })

      const contexts: BrowserContext[] = []
      const newPage = async (browser: Browser) => {
        const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, colorScheme: scheme })
        contexts.push(context)
        return context.newPage()
      }
      test.afterEach(async () => {
        await Promise.all(contexts.splice(0).map((context) => context.close()))
      })

      test('ST manager adds, edits and reads households without parcel columns; the ST members list has none', async ({ browser }) => {
        const manager = await newPage(browser)
        await keycloakLogin(manager, 'manager_st', DEMO_PASSWORD, 'manager')
        await clickMenu(manager, 'Nông hộ')
        await manager.waitForURL('**/manager/households')
        await expect(manager.getByRole('heading', { name: 'Quản lý Nông hộ', level: 1 })).toBeVisible()
        await expect(manager.getByText(NON_TEA_LEAD)).toBeVisible()
        await expect(manager.getByText('Đang tải...')).toHaveCount(0)
        await expect(manager.getByText('Số thửa')).toHaveCount(0)
        await expectNoOverflow(manager)

        const owner = `Hộ E2E ${Date.now()}`
        await manager.getByRole('button', { name: '+ Thêm nông hộ' }).click()
        await manager.getByPlaceholder('Nguyễn Văn A').fill(owner)
        await manager.getByPlaceholder('0901234567').fill(uniquePhone())
        await manager.getByRole('button', { name: 'Tạo nông hộ' }).click()
        const card = manager.locator('article', { hasText: owner })
        await expect(card).toBeVisible()
        await expectNoOverflow(manager)

        await card.getByRole('button', { name: 'Sửa' }).click()
        const form = manager.getByRole('form', { name: `Sửa thông tin ${owner}` })
        await form.getByLabel('Địa chỉ').fill('Xã E2E')
        await form.getByRole('button', { name: 'Lưu' }).click()
        await expect(manager.locator('article', { hasText: owner })).toContainText('Xã E2E')
        await expect(manager.getByText('Số thửa')).toHaveCount(0)
        await expectNoOverflow(manager)

        await clickMenu(manager, 'Quản lý thành viên')
        await manager.waitForURL('**/manager/members')
        await expect(manager.getByRole('heading', { name: 'Quản lý thành viên', level: 1 })).toBeVisible()
        // The table has loaded (its phone column is on screen), so the zero counts below are not read from an empty or failed list.
        await expect(manager.getByRole('columnheader', { name: 'Số điện thoại' })).toBeVisible()
        await expect(manager.getByRole('columnheader', { name: 'Số thửa' })).toHaveCount(0)
        await expect(manager.getByRole('columnheader', { name: 'Diện tích' })).toHaveCount(0)
        await expectNoOverflow(manager)
      })

      test('TC officer still sees parcels and area on the shared household page', async ({ browser }) => {
        const officer = await newPage(browser)
        await keycloakLogin(officer, 'officer_tc', DEMO_PASSWORD, 'officer')
        await clickMenu(officer, 'Nông hộ')
        await officer.waitForURL('**/officer/households')
        await expect(officer.getByText('Số thửa').first()).toBeVisible()
        await expect(officer.getByText('Diện tích').first()).toBeVisible()
        await expect(officer.getByRole('link', { name: 'Xem chi tiết' }).first()).toHaveAttribute('href', /\/officer\/households\/[^/]+$/)
        await expectNoOverflow(officer)
      })
    })
  }
}
