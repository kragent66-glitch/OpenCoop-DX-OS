// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { Metadata } from 'next'
import dynamic from 'next/dynamic'
import { Map as FoldedMap, MapPin } from 'lucide-react'
import manager from '@/components/layout/AppShell/manager-page.module.css'
import styles from '@/components/features/partner-map/partner-map.module.css'

const PartnerMap = dynamic(() => import('@/components/features/partner-map/PartnerMap'), {
  ssr: false,
  loading: () => <p role="status">Đang tải bản đồ đối tác…</p>,
})

export const metadata: Metadata = {
  title: 'Bản đồ đối tác',
  description: 'Quản lý vị trí và thông tin đối tác của hợp tác xã.',
}

export default function ManagerPartnerMapPage() {
  return (
    <div className={`${manager.page} ${styles.page}`}>
      <header className={`${manager.hero} ${styles.hero}`}>
        <span className={`${manager.heroIcon} ${styles.heroIcon}`} aria-hidden="true"><FoldedMap /><MapPin /></span>
        <div className={manager.heroText}>
          <h1>Bản đồ đối tác</h1>
          <p>Quản lý và theo dõi vị trí, thông tin các đối tác của HTX.</p>
        </div>
      </header>
      <PartnerMap />
    </div>
  )
}
