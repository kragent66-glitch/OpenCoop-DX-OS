// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

'use client'

import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Coins, FileSpreadsheet, Info, Leaf } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import kit from '@/components/features/farmer-web/kit.module.css'
import { localDay } from '@/domain/shared/local-day'
import { fetchJson, LOAD_FAILED_MESSAGE } from '@/lib/api/fetch-json'
import { clockVn, dayMonthYear, money } from '@/lib/weighing/format'
import type { LeafTicket, LeafTicketPage } from '@/lib/weighing/types'
import { HouseholdSearch, type HouseholdHit } from './HouseholdSearch'
import styles from './weighing.module.css'

const kg = (value: number | string) => Number(value).toLocaleString('vi-VN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const when = (t: LeafTicket) => `${dayMonthYear(localDay(t.weighed_at))} ${clockVn(t.weighed_at)}`

/** Ticket list for managers and accountants: filters, totals, paging and the CSV export. */
export function LeafTicketList({ managerView = false }: { managerView?: boolean }) {
  const [date, setDate] = useState('')
  const [status, setStatus] = useState('')
  const [household, setHousehold] = useState<HouseholdHit | null>(null)
  const [page, setPage] = useState<LeafTicketPage | null>(null)
  const [error, setError] = useState('')
  const [loadingMore, setLoadingMore] = useState(false)

  const latestRequest = useRef<Promise<LeafTicketPage> | null>(null)
  const householdId = household?.id

  const load = useCallback(async (previous?: LeafTicketPage) => {
    const params = new URLSearchParams()
    if (date) params.set('date', date)
    if (householdId) params.set('household_id', householdId)
    if (status) params.set('status', status)
    if (previous?.next_cursor) params.set('cursor', previous.next_cursor)

    setError('')
    setLoadingMore(Boolean(previous))
    if (!previous) setPage(null)
    const request = fetchJson<LeafTicketPage>(`/api/leaf-tickets?${params}`)
    latestRequest.current = request
    try {
      const body = await request
      if (request === latestRequest.current) {
        setPage(previous ? { ...body, data: [...previous.data, ...body.data] } : body)
      }
    } catch {
      if (request === latestRequest.current) setError(LOAD_FAILED_MESSAGE)
    } finally {
      if (request === latestRequest.current) setLoadingMore(false)
    }
  }, [date, householdId, status])

  useEffect(() => {
    void load()
    return () => { latestRequest.current = null }
  }, [load])

  const csvHref = date ? `/api/leaf-tickets/export.csv?from=${date}&to=${date}` : null

  const csvAction = csvHref
    ? <a className={styles.link} href={csvHref} download>Tải CSV của ngày đã chọn</a>
    : <span className={kit.muted}>Chọn ngày để tải CSV.</span>

  return (
    <section className={kit.pn} aria-labelledby="leaf-ticket-list-title">
      <div className={kit.ph}>
        <h2 id="leaf-ticket-list-title">{managerView && <FileSpreadsheet aria-hidden="true" />}Danh sách phiếu cân</h2>
        {managerView && page && <div className={styles.csvRow}>{csvAction}</div>}
      </div>
      <div className={`${styles.filters} ${styles.pad}`}>
        <label className={kit.fl}>
          Ngày
          <input className={kit.inp} type="date" value={date} onChange={e => setDate(e.target.value)} />
        </label>
        <label className={kit.fl}>
          Trạng thái
          <select className={kit.inp} value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">Tất cả</option>
            <option value="VALID">Hợp lệ</option>
            <option value="VOIDED">Đã huỷ</option>
          </select>
        </label>
        <div className={styles.grow}>
          {household ? (
            <div className={styles.chip}>
              <span>Hộ: <strong>{household.name}</strong></span>
              <Button size="sm" variant="secondary" onClick={() => setHousehold(null)}>Bỏ lọc hộ</Button>
            </div>
          ) : (
            <HouseholdSearch label="Lọc theo hộ" onSelect={setHousehold} />
          )}
        </div>
      </div>

      {((!page && !error) || loadingMore) && (
        <p role="status" className={`${kit.muted} ${styles.pad}`}>{loadingMore ? 'Đang tải thêm phiếu cân…' : 'Đang tải phiếu cân…'}</p>
      )}
      {error && <p role="alert" className={`${styles.error} ${styles.pad}`}>{error}</p>}
      {page && (
        <>
          <dl className={`${styles.totals} ${styles.pad}`}>
            <div><dt>{managerView && <Leaf aria-hidden="true" />}Tổng kg tịnh</dt><dd>{kg(page.totals.net_kg)} kg</dd></div>
            <div><dt>{managerView && <Coins aria-hidden="true" />}Thành tiền</dt><dd>{money(page.totals.amount_vnd)} đ</dd></div>
          </dl>
          {!managerView && <div className={`${styles.csvRow} ${styles.pad}`}>{csvAction}</div>}
          {page.data.length === 0 ? (
            <p className={`${kit.muted} ${styles.pad}`}>{managerView && <Info size={18} aria-hidden="true" />}Không có phiếu nào theo bộ lọc này.</p>
          ) : (
            <div className={styles.tableScroll} role={managerView ? 'region' : undefined} aria-label={managerView ? 'Bảng phiếu cân' : undefined} tabIndex={managerView ? 0 : undefined}>
              <table className={styles.table}>
                <thead>
                  <tr><th>Số phiếu</th><th>Ngày cân</th><th>Hộ</th><th>Nương</th><th>Phẩm cấp</th><th>Kg tịnh</th><th>Thành tiền</th><th>Trạng thái</th></tr>
                </thead>
                <tbody>
                  {page.data.map(t => (
                    <tr key={t.id}>
                      <td>{t.ticket_no}</td>
                      <td>{when(t)}</td>
                      <td>{t.household_name}</td>
                      <td>{t.parcel_code}</td>
                      <td>{t.grade_name}</td>
                      <td>{kg(t.net_kg)} kg</td>
                      <td>{money(t.amount_vnd)} đ</td>
                      <td><span className={kit.tag}>{t.status === 'VOIDED' ? 'Đã huỷ' : 'Hợp lệ'}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {page.next_cursor && (
            <div className={`${styles.pad} ${styles.center}`}>
              <Button variant="secondary" isLoading={loadingMore} onClick={() => void load(page)}>Tải thêm</Button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
