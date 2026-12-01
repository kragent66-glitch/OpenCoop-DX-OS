// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Runs against the real stack (E2E_CORE=1, E2E_BASE_URL=http://localhost:3000) in CI job browser-core, after
// `make platform-smoke` left a decided TC proposal in history. Logs in through Keycloak, like the other stack specs.
import { expect, test, type Page } from '@playwright/test'
import { keycloakLogin, SMOKE_PASSWORD } from '../helpers/keycloak-login'

test.skip(!process.env.E2E_CORE, 'Needs the real stack: set E2E_CORE=1')

const MANAGER = 'smoke_manager_tc'

interface ListedProposal {
  id: string
  titleVi: string
  status: string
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
    test(`command center v2 on ${vp.name} ${theme}: lanes, deep link to a proposal outside the open list, no overflow`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.addInitScript((t) => localStorage.setItem('opentea-theme', t), theme)
      await keycloakLogin(page, MANAGER, SMOKE_PASSWORD, 'manager')

      await page.goto('/manager/ai')
      await expect(page.getByText('Hộp duyệt đề xuất AI')).toBeVisible()
      // The auto lane is always present, with or without runs today.
      await expect(page.getByRole('heading', { name: 'Tự chạy' })).toBeVisible()

      // The deep link must prove something: a decided proposal that the open list does not contain.
      const openIds = new Set((await listed(page, 'open')).map((p) => p.id))
      const target = (await listed(page, 'history')).find((p) => !openIds.has(p.id))
      expect(target, 'the smoke must leave a decided TC proposal in history').toBeTruthy()

      await page.goto(`/manager/ai?proposal=${target!.id}`)
      const card = page.locator(`#proposal-${target!.id}`)
      await expect(card).toBeVisible()
      await expect(card.getByRole('heading', { name: target!.titleVi })).toBeVisible()
      // A decided card shows no live decision buttons.
      await expect(card.getByRole('button', { name: 'Duyệt', exact: true })).toHaveCount(0)

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
      expect(overflow).toBe(false)
    })
  }
}
