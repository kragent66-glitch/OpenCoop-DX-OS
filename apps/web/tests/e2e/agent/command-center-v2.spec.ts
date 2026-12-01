// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Runs against the real stack (E2E_CORE=1, E2E_BASE_URL=http://localhost:3000) in CI job browser-core. The job runs
// platform/tests/seed-command-center.sh before this spec; it exports COMMAND_CENTER_SEED with the seeded proposal ids:
// `decided` is rejected (not in the open list), `batch` is three open, batch-eligible proposals of TC.
// Logs in through Keycloak, like the other stack specs.
import { expect, test, type Page } from '@playwright/test'
import { keycloakLogin, SMOKE_PASSWORD } from '../helpers/keycloak-login'

test.skip(!process.env.E2E_CORE, 'Needs the real stack: set E2E_CORE=1')

const MANAGER = 'smoke_manager_tc'

interface Seed {
  decided: string
  batch: string[]
}

interface ListedProposal {
  id: string
  titleVi: string
  status: string
}

function seed(): Seed {
  const raw = process.env.COMMAND_CENTER_SEED
  if (!raw) throw new Error('COMMAND_CENTER_SEED is empty: run platform/tests/seed-command-center.sh seed before this spec')
  return JSON.parse(raw) as Seed
}

async function listed(page: Page, view: 'open' | 'history'): Promise<ListedProposal[]> {
  const res = await page.request.get(`/api/agent/proposals?view=${view}`)
  expect(res.ok(), `GET proposals?view=${view}`).toBe(true)
  return (await res.json()).data as ListedProposal[]
}

for (const vp of [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'mobile', width: 390, height: 844 },
]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`command center v2 on ${vp.name} ${theme}: deep link to a decided proposal shows its card with no live buttons, no overflow`, async ({ page }) => {
      const { decided } = seed()
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.addInitScript((t) => localStorage.setItem('opentea-theme', t), theme)
      await keycloakLogin(page, MANAGER, SMOKE_PASSWORD, 'manager')

      // The decided proposal is not in the open list, so the deep link must fetch it by id.
      const openIds = new Set((await listed(page, 'open')).map((p) => p.id))
      expect(openIds.has(decided), 'the seeded decided proposal must be outside the open list').toBe(false)
      const target = (await listed(page, 'history')).find((p) => p.id === decided)
      expect(target, 'the seeded decided proposal is in history').toBeTruthy()

      await page.goto(`/manager/ai?proposal=${decided}`)
      await expect(page.getByText('Hộp duyệt đề xuất AI')).toBeVisible()
      const card = page.locator(`#proposal-${decided}`)
      await expect(card).toBeVisible()
      await expect(card.getByRole('heading', { name: target!.titleVi })).toBeVisible()
      // The focused card carries the highlight class and a visible outline.
      await expect(card).toHaveClass(/focused/)
      expect(await card.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid')
      // A decided card shows no live decision buttons.
      await expect(card.getByRole('button', { name: 'Duyệt', exact: true })).toHaveCount(0)
      await expect(card.getByRole('button', { name: 'Từ chối', exact: true })).toHaveCount(0)

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
      expect(overflow).toBe(false)
    })
  }
}

// Mutates the stack (the batch approve executes), so it runs once, on desktop in light mode.
test('batch of three approvals leaves the open lane', async ({ page }) => {
  const { batch } = seed()
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.addInitScript((t) => localStorage.setItem('opentea-theme', t), 'light')
  await keycloakLogin(page, MANAGER, SMOKE_PASSWORD, 'manager')

  await page.goto('/manager/ai')
  await expect(page.getByText('Hộp duyệt đề xuất AI')).toBeVisible()
  const openIds = new Set((await listed(page, 'open')).map((p) => p.id))
  for (const id of batch) expect(openIds.has(id), `batch proposal ${id} is open`).toBe(true)

  for (const id of batch) {
    await page.locator(`#proposal-${id}`).getByRole('checkbox').check()
  }
  await page.getByRole('button', { name: 'Duyệt 3 đề xuất' }).click()
  await expect(page.getByRole('list', { name: 'Kết quả lô gần nhất' })).toBeVisible()

  for (const id of batch) {
    await expect(page.locator(`#proposal-${id}`)).toHaveCount(0)
  }
})
