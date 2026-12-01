// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

'use client'

import Link from 'next/link'
import React, { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import kit from '@/components/features/farmer-web/kit.module.css'
import { fetchJson, LOAD_FAILED_MESSAGE } from '@/lib/api/fetch-json'
import {
  CHANNEL_LABEL,
  ROLE_PREFIX,
  KIND_LABEL,
  STATUS_LABEL,
  buildConversationsUrl,
  relativeTime,
  type ConversationFilters,
} from './care-format'
import styles from './care.module.css'
import { CARE_PAGE_SIZE, type CareListItem, type CareStatus } from './types'

interface ListResponse {
  items: CareListItem[]
  total: number
}

const PILL_CLASS: Record<CareStatus, string> = {
  open: styles.pillOpen,
  handed_off: styles.pillHandedOff,
  closed: styles.pillClosed,
}

/** Customer conversations of the cooperative (sales and CSKH), filtered and paged. */
export function ConversationListPanel({ basePath }: { basePath: string }) {
  const [filters, setFilters] = useState<ConversationFilters>({ kind: '', status: '' })
  const [page, setPage] = useState(1)
  const [list, setList] = useState<ListResponse | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [retryKey, setRetryKey] = useState(0)

  useEffect(() => {
    let active = true
    setList(null)
    setLoadError(false)
    fetchJson<{ data: ListResponse }>(buildConversationsUrl(filters, page))
      .then((body) => {
        if (active) setList(body.data)
      })
      .catch(() => {
        if (active) setLoadError(true)
      })
    return () => {
      active = false
    }
  }, [filters, page, retryKey])

  const changeFilter = (patch: Partial<ConversationFilters>) => {
    setFilters((current) => ({ ...current, ...patch }))
    setPage(1)
  }

  const total = list?.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / CARE_PAGE_SIZE))
  const filtered = filters.kind !== '' || filters.status !== ''

  return (
    <section className={kit.pn} aria-labelledby="conversation-list-title">
      <div className={kit.ph}>
        <h2 id="conversation-list-title">Hội thoại</h2>
      </div>
      <div className={styles.filters}>
        <label className={kit.fl}>
          Loại
          <select className={kit.inp} value={filters.kind} onChange={(e) => changeFilter({ kind: e.target.value as ConversationFilters['kind'] })}>
            <option value="">Tất cả</option>
            <option value="sales">Bán hàng</option>
            <option value="cs">CSKH</option>
          </select>
        </label>
        <label className={kit.fl}>
          Trạng thái
          <select className={kit.inp} value={filters.status} onChange={(e) => changeFilter({ status: e.target.value as ConversationFilters['status'] })}>
            <option value="">Tất cả</option>
            <option value="open">Đang mở</option>
            <option value="handed_off">Người đang tiếp nhận</option>
            <option value="closed">Đã đóng</option>
          </select>
        </label>
      </div>

      {loadError && (
        <div className={styles.stateBox}>
          <p role="alert" className={styles.error}>{LOAD_FAILED_MESSAGE}</p>
          <Button variant="secondary" size="sm" onClick={() => setRetryKey((key) => key + 1)}>Thử lại</Button>
        </div>
      )}
      {!loadError && list === null && <p role="status" className={styles.empty}>Đang tải hội thoại...</p>}
      {list?.items.length === 0 && (
        <p className={styles.empty}>{filtered ? 'Không có hội thoại nào với bộ lọc này.' : 'Chưa có hội thoại nào'}</p>
      )}
      {list && list.items.length > 0 && (
        <ul className={styles.rows}>
          {list.items.map((item) => (
            <li key={item.id}>
              <ConversationRow item={item} basePath={basePath} />
            </li>
          ))}
        </ul>
      )}
      {list && total > CARE_PAGE_SIZE && (
        <nav className={styles.pager} aria-label="Phân trang hội thoại">
          <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((current) => current - 1)}>Trang trước</Button>
          <span>Trang {page} / {pageCount}</span>
          <Button variant="secondary" size="sm" disabled={page >= pageCount} onClick={() => setPage((current) => current + 1)}>Trang sau</Button>
        </nav>
      )}
    </section>
  )
}

function ConversationRow({ item, basePath }: { item: CareListItem; basePath: string }) {
  const preview = item.last_message ? `${ROLE_PREFIX[item.last_message.role]} ${item.last_message.content}` : 'Chưa có tin nhắn'
  return (
    <Link href={`${basePath}/conversations/${item.id}`} className={styles.row}>
      <span className={styles.rowMain}>
        <span className={styles.rowTop}>
          <strong className={styles.customer}>{item.customer_label}</strong>
          <span className={styles.badge}>{CHANNEL_LABEL[item.channel]}</span>
          <span className={styles.meta}>{KIND_LABEL[item.kind]}</span>
        </span>
        <span className={styles.preview}>{preview}</span>
      </span>
      <span className={styles.rowSide}>
        <span className={`${styles.pill} ${PILL_CLASS[item.status]}`}>{STATUS_LABEL[item.status]}</span>
        {item.assigned_to_me && <span className={styles.mine}>Bạn đang tiếp nhận</span>}
        <time dateTime={item.last_message_at} className={styles.time}>{relativeTime(item.last_message_at)}</time>
      </span>
    </Link>
  )
}
