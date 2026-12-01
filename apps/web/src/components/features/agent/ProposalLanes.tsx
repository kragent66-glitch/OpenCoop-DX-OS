// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ReactNode } from 'react'
import type { Risk } from '@/domain/agent/proposal'
import type { ProposalInboxItem } from './ProposalInbox'
import styles from './ProposalLanes.module.css'

export const RISK_LABEL: Record<Risk, string> = {
  low: 'Rủi ro thấp',
  medium: 'Rủi ro trung bình',
  high: 'Rủi ro cao',
}

const RISK_ORDER: Risk[] = ['high', 'medium', 'low']

/** The approval lane: the open proposals that wait for a person, one group per risk, highest first. */
export function ProposalLanes({ items, renderItem }: { items: ProposalInboxItem[]; renderItem: (item: ProposalInboxItem) => ReactNode }) {
  return (
    <div className={styles.lanes}>
      {RISK_ORDER.map((risk) => {
        const group = items.filter((item) => item.risk === risk)
        if (group.length === 0) return null
        return (
          <section key={risk} aria-label={RISK_LABEL[risk]} className={styles.group}>
            <h3 className={styles.groupTitle}>{RISK_LABEL[risk]}</h3>
            <div className={styles.list}>{group.map((item) => renderItem(item))}</div>
          </section>
        )
      })}
    </div>
  )
}
