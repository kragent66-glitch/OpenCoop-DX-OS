// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

'use client'

import React, { useState } from 'react'
import { CalendarDays, ClipboardList, Download, Plus } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import kit from '@/components/features/farmer-web/kit.module.css'
import styles from './weighing.module.css'
import { LeafPriceBoard } from './LeafPriceBoard'
import { LeafGradeSection } from './LeafGradeSection'

/** Price board and grade list on one screen; a grade change reloads the price board. */
export function LeafPricesPanel() {
  const [revision, setRevision] = useState(0)
  return (
    <>
      <LeafPriceBoard revision={revision} />
      <section aria-labelledby="price-history-title" className={kit.pn}>
        <div className={kit.ph}>
          <ClipboardList aria-hidden="true" />
          <h2 id="price-history-title">Phiên bản lịch sử</h2>
          <small className={styles.historyStatus}>Chưa hỗ trợ</small>
        </div>
        <fieldset className={styles.historyFields} disabled aria-labelledby="price-history-title">
          <div>
            <label className={kit.fl}>Loại chè
              <select className={kit.inp} aria-label="Lọc lịch sử theo loại chè"><option>Chọn loại chè</option></select>
            </label>
            <Button variant="secondary" disabled><CalendarDays size={17} />Đã lưu</Button>
            <Button variant="secondary" disabled aria-label="Tải lịch sử giá"><Download size={17} /></Button>
          </div>
          <div>
            <label className={kit.fl}>Lý do cập nhật
              <input className={kit.inp} placeholder="Nhập lý do…" />
            </label>
            <Button variant="secondary" disabled><Plus size={18} />Thêm phiên bản</Button>
          </div>
        </fieldset>
      </section>
      <details className={styles.gradeDetails}>
        <summary>Quản lý phẩm cấp búp</summary>
        <LeafGradeSection onChanged={() => setRevision(r => r + 1)} />
      </details>
    </>
  )
}
