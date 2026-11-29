// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { PrismaInstalledAppRepository } from '@/infrastructure/db/repositories/prisma-installed-app-repository'
import { createCardFetcher, loadAppCards } from '@/lib/apps/app-dashboards'
import type { AppRole } from '@/lib/apps/app-nav'

// One fetcher per server process, so its 15 s cache is shared by every dashboard render.
// The token is read when a card is fetched, not when this module loads.
const fetchCards = createCardFetcher({
  getToken: async () => (await import('@/lib/auth/core-token')).getCoreToken(),
  fetchImpl: (input, init) => fetch(input, init),
  now: Date.now,
})

/** The app cards for a dashboard page; never throws. */
export const loadDashboardCards = (role: AppRole, htxCode: string) => loadAppCards(new PrismaInstalledAppRepository(), role, htxCode, fetchCards)
