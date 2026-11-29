// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { LeafPricesPanel } from '@/components/features/weighing/LeafPricesPanel'
import styles from '@/components/features/weighing/weighing.module.css'

export default function LeafPricesPage() {
  return (
    <div className={styles.weighingPage}>
      <header className={styles.weighingHero}>
        <div>
          <h1>Giá thu mua</h1>
          <p>Thiết lập và quản lý giá thu mua nguyên liệu theo từng loại chè.</p>
        </div>
      </header>
      <LeafPricesPanel />
    </div>
  )
}
