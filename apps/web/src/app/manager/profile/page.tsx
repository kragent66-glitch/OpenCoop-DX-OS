// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import Link from 'next/link'
import { Eye, Landmark, Layers, Leaf, Ruler, Users } from 'lucide-react'
import { NotFoundError } from '@/domain/errors'
import { GetHtxProfileUseCase } from '@/application/useCases/GetHtxProfileUseCase'
import { CoreGatewayClient } from '@/infrastructure/core/core-gateway.client'
import { GatewayHtxProfileReader } from '@/infrastructure/core/gateway-htx-profile-reader'
import { prisma } from '@/infrastructure/db/prisma.client'
import { requireTenant } from '@/lib/api/tenant'
import { auth } from '@/auth'
import { isTeaOrUnknown } from '@/domain/packs/tea-scope'
import { ProfileForm } from './_components/ProfileForm'
import { TrainingConsentSwitch } from './_components/TrainingConsentSwitch'
import { AccountSection } from '@/components/ui'
import { Panel } from '@/components/ui/Panel'
import { TelegramLinkCard } from '@/components/features/telegram/TelegramLinkCard'
import { ZaloLinkCard } from '@/components/features/zalo/ZaloLinkCard'
import { PublicNamesSetting } from '@/components/features/certificates/PublicNamesSetting'
import layout from '@/components/layout/AppShell/manager-page.module.css'
import styles from './page.module.css'

async function loadOverview(htxProfileId: string) {
  try {
    const [households, parcels] = await Promise.all([
      prisma.household.count({ where: { htx_profile_id: htxProfileId } }),
      prisma.parcel.findMany({ where: { household: { htx_profile_id: htxProfileId } }, select: { area_ha: true } }),
    ])
    return { households, parcels: parcels.length, area: parcels.reduce((sum, p) => sum + (p.area_ha || 0), 0) }
  } catch {
    return null
  }
}

export default async function HtxProfilePage() {
  const { htxCode } = await requireTenant()
  const session = await auth()
  const useCase = new GetHtxProfileUseCase(new GatewayHtxProfileReader(new CoreGatewayClient('manager')))

  // F4: a cooperative without a profile row renders the empty state. A gateway failure is not "not found": it rethrows to the error boundary.
  let profile = null
  try {
    profile = await useCase.execute(htxCode)
  } catch (error) {
    if (!(error instanceof NotFoundError)) throw error
  }
  const overview = profile ? await loadOverview(profile.id) : null
  const number = (value: number) => value.toLocaleString('vi-VN', { maximumFractionDigits: 1 })

  return (
    <div className={`${layout.page} ${styles.profile}`}>
      <header className={`${layout.hero} ${styles.hero}`}>
        <span className={layout.heroIcon}><Landmark aria-hidden="true" /></span>
        <div className={layout.heroText}>
          <h1>Hồ sơ HTX</h1>
          <p>Thông tin liên hệ, hiện trạng sản xuất và gian hàng công khai của HTX.</p>
        </div>
        <div className={`${layout.heroActions} ${styles.heroActions}`}>
          <Link href={`/htx/${encodeURIComponent(htxCode)}`} className={styles.storefront}>
            <Eye size={17} aria-hidden="true" /> Xem gian hàng công khai
          </Link>
        </div>
      </header>

      <div className={styles.columns}>
        <ProfileForm initialData={profile} />
        <div className={styles.column}>
          <Panel title="Tổng quan HTX" icon={<Leaf size={20} />} className={`${layout.panel} ${styles.panel}`}>
            <div className={styles.overview}>
              <div className={styles.identity}>
                <span className={styles.logo} aria-hidden="true"><Leaf size={30} /></span>
                <div><strong>{profile?.name ?? 'Chưa có hồ sơ'}</strong><small>Mã HTX: {htxCode}</small></div>
              </div>
              {overview && (
                <dl className={styles.stats}>
                  <div><dt><Ruler /> Diện tích thửa</dt><dd>{number(overview.area)} ha</dd></div>
                  <div><dt><Layers /> Thửa đất</dt><dd>{number(overview.parcels)}</dd></div>
                  <div><dt><Users /> Hộ thành viên</dt><dd>{number(overview.households)}</dd></div>
                </dl>
              )}
            </div>
          </Panel>
          <TelegramLinkCard role="manager" />
          <ZaloLinkCard />
          <div className={styles.settings}>
            <PublicNamesSetting />
            {isTeaOrUnknown(profile?.enabledPacks) && <TrainingConsentSwitch />}
          </div>
          <AccountSection name={session?.user?.name || 'Trưởng HTX'} role="manager" />
        </div>
      </div>
    </div>
  )
}
