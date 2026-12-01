// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ProposalInboxItem } from './ProposalInbox'
import styles from './PolicyChips.module.css'

type ChipTone = 'block' | 'review' | 'info'

interface Chip {
  key: string
  tone: ChipTone
  text: string
}

/** The stored policy verdicts that did not allow, plus the money, food safety and draft-sender flags. Every chip carries its words, never colour alone. */
export function PolicyChips({ item }: { item: ProposalInboxItem }) {
  const chips: Chip[] = [
    ...(item.policy?.verdicts ?? [])
      .filter((verdict) => verdict.outcome !== 'allow')
      .map((verdict, idx) => ({
        key: `verdict-${idx}`,
        tone: (verdict.outcome === 'block' ? 'block' : 'review') as ChipTone,
        text: `${verdict.outcome === 'block' ? 'Bị chặn' : 'Cần người duyệt'}: ${verdict.reason_vi}`,
      })),
    ...(item.money ? [{ key: 'money', tone: 'info' as ChipTone, text: 'Tiền' }] : []),
    ...(item.foodSafety ? [{ key: 'food-safety', tone: 'info' as ChipTone, text: 'An toàn thực phẩm' }] : []),
    ...(item.requestedByName ? [{ key: 'requester', tone: 'info' as ChipTone, text: `Do ${item.requestedByName} gửi` }] : []),
  ]
  if (chips.length === 0) return null

  return (
    <ul className={styles.chips} aria-label="Luật và nguồn của đề xuất">
      {chips.map((chip) => (
        <li key={chip.key} className={`${styles.chip} ${styles[chip.tone]}`}>
          {chip.text}
        </li>
      ))}
    </ul>
  )
}
