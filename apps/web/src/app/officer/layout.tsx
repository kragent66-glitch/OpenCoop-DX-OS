// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { auth } from '@/auth'
import { redirect } from 'next/navigation'
import { AppShell } from '@/components/layout/AppShell'
import { NoHtxNotice } from '@/components/layout/NoHtxNotice'
import { prisma } from '@/infrastructure/db/prisma.client'
import { PrismaHtxProfileRepository } from '@/infrastructure/db/repositories/PrismaHtxProfileRepository'
import { PostgresStaffTaskRepository } from '@/infrastructure/db/agent/PostgresStaffTaskRepository'
import { PrismaProposalRepository } from '@/infrastructure/db/agent/PrismaProposalRepository'
import { PrismaInstalledAppRepository } from '@/infrastructure/db/repositories/prisma-installed-app-repository'
import { menuFor } from '@/lib/navigation/role-menus'
import { toNavItems } from '@/lib/navigation/nav-items'
import { redirectIfPackMissing } from '@/lib/navigation/pack-guard'
import { loadAppNavItems } from '@/lib/apps/app-nav'
import { loadAppFeed } from '@/lib/apps/feed-loader'

export default async function OfficerLayout({ children }: { children: React.ReactNode }) {
  const session = await auth()
  if (!session) redirect('/login')
  if (session.user.role !== 'officer') redirect('/unauthorized')

  const profileRepo = new PrismaHtxProfileRepository(prisma)
  // Without an HTX the pages would only show empty data; the shell stays so sign-out is reachable.
  const htxProfile = session.user.htxCode ? await profileRepo.getProfile(session.user.htxCode) : null
  const packs = htxProfile?.enabledPacks ?? []
  if (htxProfile) redirectIfPackMissing('officer', packs)

  const openProposals = session.user.htxCode ? await new PrismaProposalRepository().countOpen(session.user.htxCode) : 0

  const openTasks = session.user.htxCode && session.user.id
    ? ((await new PostgresStaffTaskRepository().openCountByAssignee(session.user.htxCode)).get(`user:${session.user.id}`) ?? 0)
    : 0

  const navItems = [
    ...toNavItems(menuFor('officer', packs), { '/officer/ai': openProposals, '/officer/tasks': openTasks }),
    ...(await loadAppNavItems(new PrismaInstalledAppRepository(), 'officer', session.user.htxCode ?? null, loadAppFeed)).map((item) => ({ ...item, group: 'Ứng dụng' })),
  ]

  return (
    <AppShell 
      role="officer" 
      roles={session.user.roles}
      userName={session.user.name || 'Cán bộ Kỹ thuật'} 
      navItems={navItems}
      htxName={htxProfile?.name || 'Chưa cập nhật'}
      htxLocation={htxProfile?.address || ''}
    >
      {htxProfile ? children : <NoHtxNotice />}
    </AppShell>
  )
}

