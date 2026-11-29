// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { auth } from '@/auth'
import { redirect } from 'next/navigation'
import { AppShell } from '@/components/layout/AppShell'
import { NoHtxNotice } from '@/components/layout/NoHtxNotice'
import { PrismaInstalledAppRepository } from '@/infrastructure/db/repositories/prisma-installed-app-repository'
import { menuFor } from '@/lib/navigation/role-menus'
import { toNavItems } from '@/lib/navigation/nav-items'
import { redirectIfPackMissing } from '@/lib/navigation/pack-guard'
import { loadAppNavItems } from '@/lib/apps/app-nav'
import { loadAppFeed } from '@/lib/apps/feed-loader'
import { prisma } from '@/infrastructure/db/prisma.client'
import { PrismaHtxProfileRepository } from '@/infrastructure/db/repositories/PrismaHtxProfileRepository'

export default async function AccountantLayout({ children }: { children: React.ReactNode }) {
  const session = await auth()
  if (!session) redirect('/login')
  if (session.user.role !== 'accountant') redirect('/unauthorized')

  // Without an HTX the pages would only show empty data; the shell stays so sign-out is reachable.
  const htxProfile = session.user.htxCode ? await new PrismaHtxProfileRepository(prisma).getProfile(session.user.htxCode) : null
  const packs = htxProfile?.enabledPacks ?? []
  if (htxProfile) redirectIfPackMissing('accountant', packs)

  // The weighing, price, supplies and settlement screens join this menu in sub-projects 3 and 4.
  const navItems = [
    ...toNavItems(menuFor('accountant', packs)),
    ...(await loadAppNavItems(new PrismaInstalledAppRepository(), 'accountant', session.user.htxCode ?? null, loadAppFeed)).map((item) => ({ ...item, group: 'Ứng dụng' })),
  ]

  return (
    <AppShell
      role="accountant"
      roles={session.user.roles}
      userName={session.user.name || 'Kế toán'}
      navItems={navItems}
      htxName={htxProfile?.name || 'Chưa cập nhật'}
      htxLocation={htxProfile?.address || ''}
    >
      {htxProfile ? children : <NoHtxNotice />}
    </AppShell>
  )
}
