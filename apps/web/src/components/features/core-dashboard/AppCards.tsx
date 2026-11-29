// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import Link from 'next/link'
import { CircleAlert, CircleCheck, TriangleAlert } from 'lucide-react'
import { Panel } from '@/components/ui'
import type { AppCard } from '@/lib/apps/app-dashboards'
import styles from './core-dashboard.module.css'

// The icon and the word say the status as well as the colour does.
const STATUS = {
  ok: { label: 'Bình thường', Icon: CircleCheck },
  warn: { label: 'Cần chú ý', Icon: TriangleAlert },
  alert: { label: 'Cảnh báo', Icon: CircleAlert },
} as const

function CardBody({ card }: { card: AppCard }) {
  const { label: statusLabel, Icon } = STATUS[card.status]
  return (
    <>
      <span className={styles.cardApp}>{card.appName}</span>
      <span className={styles.cardLabel}>{card.label}</span>
      <span className={styles.cardValue}>
        <strong>{card.value}</strong>
        {card.unit && <small>{card.unit}</small>}
      </span>
      <span className={styles.cardStatus}><Icon size={15} aria-hidden="true" />{statusLabel}</span>
    </>
  )
}

/** The cards the installed apps declare for this role; all text from an app is rendered as text. Nothing renders without a card. */
export function AppCards({ cards }: { cards: AppCard[] }) {
  if (cards.length === 0) return null
  return (
    <Panel title="Số liệu từ ứng dụng" testId="app-cards">
      <ul className={styles.cards}>
        {cards.map((card, index) => (
          <li key={`${card.appId}-${index}`}>
            {card.href ? (
              <Link href={card.href} className={`${styles.card} ${styles.cardLink}`} data-status={card.status}><CardBody card={card} /></Link>
            ) : (
              <div className={styles.card} data-status={card.status}><CardBody card={card} /></div>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  )
}
