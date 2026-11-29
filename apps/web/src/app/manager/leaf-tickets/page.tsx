// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { LeafTicketList } from '@/components/features/weighing/LeafTicketList'
import styles from '@/components/features/weighing/weighing.module.css'

export default function ManagerLeafTicketsPage() {
  return (
    <div className={`${styles.weighingPage} ${styles.ticketPage}`}>
      <header className={styles.weighingHero}>
        <div>
          <h1>Phiếu cân</h1>
          <p>Phiếu cân cập nhật sản lượng thu hoạch, hỗ trợ đối soát và thanh toán.</p>
        </div>
      </header>
      <LeafTicketList managerView />
    </div>
  )
}
