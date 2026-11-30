// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { auth } from '@/auth'
import { redirect } from 'next/navigation'
import { AppShell } from '@/components/layout/AppShell'
import { NoHtxNotice } from '@/components/layout/NoHtxNotice'
import { prisma } from '@/infrastructure/db/prisma.client'
import { CoreGatewayClient } from '@/infrastructure/core/core-gateway.client'
import { GatewayNotificationReader } from '@/infrastructure/core/gateway-notification-reader'
import { PrismaHtxProfileRepository } from '@/infrastructure/db/repositories/PrismaHtxProfileRepository'
import { PrismaInstalledAppRepository } from '@/infrastructure/db/repositories/prisma-installed-app-repository'
import { menuFor } from '@/lib/navigation/role-menus'
import { toNavItems } from '@/lib/navigation/nav-items'
import { redirectIfPackMissing } from '@/lib/navigation/pack-guard'
import { loadAppNavItems } from '@/lib/apps/app-nav'
import { loadAppFeed } from '@/lib/apps/feed-loader'

export default async function FarmerLayout({ children }: { children: React.ReactNode }) {
  const session = await auth()
  if (!session) redirect('/login')
  if (session.user.role !== 'farmer') redirect('/unauthorized')

  const profileRepo = new PrismaHtxProfileRepository(prisma)
  // Without an HTX the pages would only show empty data; the shell stays so sign-out is reachable.
  const htxProfile = session.user.htxCode ? await profileRepo.getProfile(session.user.htxCode) : null
  const packs = htxProfile?.enabledPacks ?? []
  if (htxProfile) redirectIfPackMissing('farmer', packs)

  // Menu counts and the phone under the name. The menu still renders when they cannot be read.
  let phone: string | undefined
  let pendingJournals = 0
  let pendingReports = 0
  let unread = 0
  try {
    const household = await prisma.household.findFirst({ where: { keycloak_user_id: session.user.id }, select: { id: true, phone: true } })
    phone = household?.phone
    if (household) {
      ;[pendingJournals, pendingReports, unread] = await Promise.all([
        prisma.journalEntry.count({ where: { parcel: { household_id: household.id }, status: 'PENDING_APPROVAL' } }),
        prisma.diseaseReport.count({ where: { household_id: household.id, status: 'PENDING' } }),
        // Its own catch: a Hasura hiccup must not blank the other two badges.
        new GatewayNotificationReader(new CoreGatewayClient('farmer')).countUnread(session.user.id ?? '').catch(() => 0),
      ])
    }
  } catch {
    // no counts on this render
  }

  const navItems = [
    ...toNavItems(menuFor('farmer', packs), { '/farmer/journal': pendingJournals, '/farmer/diagnosis': pendingReports, '/farmer/notifications': unread }),
    ...(await loadAppNavItems(new PrismaInstalledAppRepository(), 'farmer', session.user.htxCode ?? null, loadAppFeed)).map((item) => ({ ...item, group: 'Ứng dụng' })),
  ]

  return (
    <AppShell 
      role="farmer" 
      roles={session.user.roles}
      userName={session.user.name || 'Nông dân'} 
      navItems={navItems}
      htxName={htxProfile?.name || 'Chưa cập nhật'}
      htxLocation={htxProfile?.address || ''}
      phone={phone}
    >
      {htxProfile ? children : <NoHtxNotice />}
    </AppShell>
  )
}
