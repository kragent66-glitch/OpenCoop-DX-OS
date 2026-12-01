// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { expect, test } from '@playwright/test'
import { mockSessionCookie } from '../helpers/forged-session'

const APPROVAL_IDS = [
  '00000000-0000-0000-0000-000000000011',
  '00000000-0000-0000-0000-000000000012',
  '00000000-0000-0000-0000-000000000013',
]
const HIGH_ID = '00000000-0000-0000-0000-000000000014'
const AUTO_ID = '00000000-0000-0000-0000-000000000015'

const base = {
  agent: 'journal-review',
  kind: 'notification.internal',
  reasonVi: 'Nhắc nhở nội bộ theo lịch.',
  createdAt: '2026-11-30T01:00:00.000Z',
  expiresAt: '2026-12-03T01:00:00.000Z',
  preview: ['Gửi nhắc lịch thu hái cho tổ 2'],
  canDecide: true,
  editableFields: [],
  payload: {},
  status: 'proposed',
  batchEligible: true,
  foodSafety: false,
  money: false,
  policy: null,
  evidence: { rows: [], sha256: 'x' },
}

const OPEN_ITEMS = [
  ...APPROVAL_IDS.map((id, i) => ({ ...base, id, titleVi: `Nhắc lịch số ${i + 1}`, risk: 'low' })),
  {
    ...base,
    id: HIGH_ID,
    titleVi: 'Duyệt nhật ký phun thuốc',
    kind: 'journal.approve',
    risk: 'high',
    batchEligible: false,
    money: true,
    policy: { verdicts: [{ rule: 'bounds', outcome: 'require_human', reason_vi: 'Vượt ngưỡng số lượng' }], evaluated_at: '2026-11-30T01:00:00.000Z', digest: 'd' },
  },
  { ...base, id: AUTO_ID, titleVi: 'Nhắc lịch chăm sóc', risk: 'low', runAt: '2026-12-01T05:00:00.000Z' },
]

const AUTOPILOT = {
  enabled: true,
  daily_cap: 5,
  unlocked_kinds: [],
  kinds: [],
  today: { ran: 0, blocked: 0, pending: 1, items: [] },
}

for (const vp of [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'mobile', width: 390, height: 844 },
]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`command center v2 on ${vp.name} ${theme}: two lanes, batch, chips, deep link, no horizontal overflow`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.addInitScript((t) => localStorage.setItem('opentea-theme', t), theme)
      await mockSessionCookie(page, 'manager', 'Trưởng HTX', 'mgr-1')

      await page.route(/\/api\/agent\/proposals\?/, async (route) => {
        await route.fulfill({ status: 200, json: { data: OPEN_ITEMS } })
      })
      await page.route(`**/api/agent/proposals/${HIGH_ID}`, async (route) => {
        await route.fulfill({ status: 200, json: { data: OPEN_ITEMS[3] } })
      })
      await page.route('**/api/agent/proposals/batch-decision', async (route) => {
        const body = route.request().postDataJSON() as { ids: string[] }
        await route.fulfill({ status: 200, json: { data: { results: body.ids.map((id) => ({ id, outcome: 'executed' })) } } })
      })
      await page.route('**/api/agent/autopilot', async (route) => {
        await route.fulfill({ status: 200, json: { data: AUTOPILOT } })
      })
      await page.route('**/api/agent/campaigns/today', async (route) => {
        await route.fulfill({ status: 200, json: { campaign: null } })
      })

      await page.goto(`/manager/ai?proposal=${HIGH_ID}`)

      // Two lanes: the approval lane groups by risk, the auto lane shows the scheduled run.
      await expect(page.getByText('Hộp duyệt đề xuất AI')).toBeVisible()
      await expect(page.getByRole('region', { name: 'Rủi ro thấp' })).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Tự chạy' })).toBeVisible()
      await expect(page.getByText('Nhắc lịch chăm sóc')).toBeVisible()

      // The deep link opens the high-risk card.
      await expect(page.getByText('Duyệt nhật ký phun thuốc')).toBeVisible()

      // Verdict chip with its words.
      await expect(page.getByText('Cần người duyệt: Vượt ngưỡng số lượng')).toBeVisible()

      // Batch of three approvals.
      for (let i = 1; i <= APPROVAL_IDS.length; i++) {
        await page.getByRole('checkbox', { name: `Chọn đề xuất: Nhắc lịch số ${i}` }).check()
      }
      await expect(page.getByRole('button', { name: 'Duyệt 3 đề xuất' })).toBeVisible()
      await page.getByRole('button', { name: 'Duyệt 3 đề xuất' }).click()
      await expect(page.getByRole('list', { name: 'Kết quả lô gần nhất' })).toBeVisible()

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
      expect(overflow).toBe(false)
    })
  }
}
