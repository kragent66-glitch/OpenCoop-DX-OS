// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { MessageCircle } from 'lucide-react'
import styles from './care-entry-button.module.css'

/** The public pages' entry to a cooperative's care chat; rendered only when care is enabled (the page passes the link or null). */
export function CareEntryButton({ href }: { href: string }) {
  return (
    <a className={styles.button} href={href} target="_blank" rel="noopener noreferrer">
      <MessageCircle size={18} aria-hidden="true" />
      Hỏi HTX qua Telegram
    </a>
  )
}
