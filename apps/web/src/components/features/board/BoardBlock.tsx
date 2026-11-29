// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { Flag, Heart, Leaf, Package, Tag, Wallet } from 'lucide-react'
import Link from 'next/link'
import React, { useId } from 'react'
import styles from './board.module.css'

const kpiIcons = { leaf: Leaf, prices: Tag, payable: Wallet, stock: Package, receivables: Heart, alerts: Flag }

interface Props {
  title: string
  kpi?: keyof typeof kpiIcons
  /** Where the block's "more" link goes; the whole block stays readable without it. */
  href?: string
  children: React.ReactNode
  /** A block whose value failed to load shows this text instead of its content. */
  failedText?: string
}

/** One block of the director board: a titled section with its own error state. */
export function BoardBlock({ title, kpi, href, children, failedText }: Props) {
  const id = useId()
  const Icon = kpi && kpiIcons[kpi]
  return (
    <section className={kpi ? `${styles.block} ${styles.kpi} ${styles[kpi]}` : styles.block} aria-labelledby={id}>
      <div className={styles.blockHead}>
        <h2 id={id} className={styles.blockTitle}>
          {Icon ? <><Icon size={19} aria-hidden="true" /><span>{title}</span></> : title}
        </h2>
        {href && <Link href={href} className={styles.blockLink}>Xem chi tiết</Link>}
      </div>
      {failedText ? <p role="status" className={styles.failed}>{failedText}</p> : children}
    </section>
  )
}
