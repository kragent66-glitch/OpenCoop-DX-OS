// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import Link from 'next/link'
import { LayoutGrid } from 'lucide-react'
import { EmptyState } from '@/components/ui'
import { NoticesAndWeather } from '@/components/features/dashboard/NoticesAndWeather'
import type { AppCard } from '@/lib/apps/app-dashboards'
import { AppCards } from './AppCards'
import styles from './core-dashboard.module.css'

type Role = 'manager' | 'officer' | 'farmer' | 'accountant'

function greeting(now: Date): string {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: 'numeric', hourCycle: 'h23' }).format(now))
  return hour < 12 ? 'Chào buổi sáng' : hour < 18 ? 'Chào buổi chiều' : 'Chào buổi tối'
}

/** The dashboard of a cooperative without an industry pack: greeting, cooperative, notices and weather, and the cards of its apps. One component for the four roles. */
export function CoreDashboard({ role, userName, htxName, cards }: { role: Role; userName: string; htxName: string; cards: AppCard[] }) {
  const now = new Date()
  const date = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(now)
  return (
    <main className={styles.page}>
      <header className={styles.banner}>
        <p className={styles.coop}>{htxName}</p>
        <h1>{`${greeting(now)}, ${userName}`}</h1>
        <p className={styles.date}>{date}</p>
      </header>

      <AppCards cards={cards} />
      {cards.length === 0 && (
        <section className={styles.empty} aria-label="Ứng dụng">
          <EmptyState
            icon={<LayoutGrid size={32} />}
            title={role === 'manager' ? 'Chưa có ứng dụng nào đưa số liệu lên đây.' : 'Hợp tác xã chưa có ứng dụng nào.'}
            description={role === 'manager' ? 'Mở Kho ứng dụng để cài và bật ứng dụng cho hợp tác xã.' : undefined}
            action={role === 'manager' ? <Link href="/manager/app-store" className={styles.storeLink}>Kho ứng dụng</Link> : undefined}
          />
        </section>
      )}

      <NoticesAndWeather role={role} />
    </main>
  )
}
