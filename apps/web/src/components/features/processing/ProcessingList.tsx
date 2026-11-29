// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

'use client'

import Link from 'next/link'
import React, { useEffect, useRef, useState } from 'react'
import { Check, FileText, Leaf, Settings } from 'lucide-react'
import { DRY_TEA_GRADE_LABELS } from '@/domain/processing/grades'
import { Button } from '@/components/ui/Button'
import kit from '@/components/features/farmer-web/kit.module.css'
import { localDay } from '@/domain/shared/local-day'
import { fetchJson, LOAD_FAILED_MESSAGE } from '@/lib/api/fetch-json'
import { processingErrorText } from '@/lib/processing/errors'
import type { BatchDetail, BatchStatus, BatchView } from '@/lib/processing/types'
import { dayMonthYear } from '@/lib/weighing/format'
import styles from './processing.module.css'

const STATUS_LABELS: Record<BatchStatus, string> = { OPEN: 'Đang mở', FINISHED: 'Đã hoàn thành', CANCELLED: 'Đã huỷ' }
const kg = (value: number) => value.toLocaleString('vi-VN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

interface Props {
  /** "/officer" or "/manager": the batch links point into the caller's own area. */
  basePath: string
}

/** The processing batches of the HTX, newest first, with the form that opens a new one. */
export function ProcessingList({ basePath }: Props) {
  const managerView = basePath === '/manager'
  const [status, setStatus] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [revision, setRevision] = useState(0)
  const opening = useRef(false)
  const [batches, setBatches] = useState<BatchView[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [processedOn, setProcessedOn] = useState(localDay(new Date()))
  const [masterName, setMasterName] = useState('')
  const [shift, setShift] = useState('')
  const [notes, setNotes] = useState('')
  const [formError, setFormError] = useState('')
  const [opened, setOpened] = useState<BatchView | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    setBatches(null)
    setLoadError('')
    const query = status ? `?status=${status}` : ''
    fetchJson<{ data: BatchView[] }>(`/api/processing-batches${query}`)
      .then(body => { if (active) setBatches(body.data) })
      .catch(() => { if (active) setLoadError(LOAD_FAILED_MESSAGE) })
    return () => { active = false }
  }, [status, revision])

  async function open() {
    if (opening.current) return
    if (!processedOn) { setFormError('Chọn ngày chế biến.'); return }
    opening.current = true
    setBusy(true)
    setFormError('')
    try {
      const res = await fetch('/api/processing-batches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          processed_on: processedOn,
          ...(masterName.trim() ? { master_name: masterName.trim() } : {}),
          ...(shift.trim() ? { shift: shift.trim() } : {}),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setFormError(processingErrorText(json?.error?.code, json?.error?.message, 'Không mở được mẻ mới.')); return }
      setOpened(json.data)
      setMasterName(''); setShift(''); setNotes('')
      if (managerView) {
        setStatus(current => current ? 'OPEN' : '')
        setSelectedId(json.data.id)
      }
      setRevision(r => r + 1)
    } catch {
      setFormError('Lỗi kết nối máy chủ.')
    } finally {
      opening.current = false
      setBusy(false)
    }
  }

  const selected = batches?.find(b => b.id === selectedId)
  const listed = managerView && selected ? [selected] : batches
  const statusField = (
    <label className={managerView ? kit.fl : styles.inlineField}>
      Trạng thái
      <select className={kit.inp} value={status} onChange={e => { setStatus(e.target.value); setSelectedId('') }}>
        <option value="">Tất cả</option>
        <option value="OPEN">Đang mở</option>
        <option value="FINISHED">Đã hoàn thành</option>
        <option value="CANCELLED">Đã huỷ</option>
      </select>
    </label>
  )
  const rows = listed && listed.length > 0 && (
    <ul className={kit.list}>
      {listed.map(b => (
        <li key={b.id} className={styles.batchRow}>
          <div className={styles.grow}>
            <Link href={`${basePath}/processing/${b.id}`} className={styles.link}><strong>{b.batch_code}</strong></Link>
            <span className={kit.muted}>{dayMonthYear(b.processed_on)}{b.master_name ? ` · ${b.master_name}` : ''} · {b.ticket_count} phiếu</span>
            <span>{kg(b.fresh_kg)} kg tươi → {kg(b.dry_kg)} kg khô{b.recovery_ratio !== null ? ` · tỷ lệ ${b.recovery_ratio.toFixed(2).replace('.', ',')} : 1` : ''}</span>
          </div>
          <div className={styles.badges}>
            <span className={kit.tag}>{STATUS_LABELS[b.status]}</span>
            {b.out_of_band && <span className={styles.outBand}>Lệch khoảng chuẩn</span>}
          </div>
        </li>
      ))}
    </ul>
  )
  const listState = (
    <>
      {loadError && <p role="alert" className={`${styles.error} ${styles.pad}`}>{loadError}</p>}
      {!loadError && batches === null && <p role="status" className={`${kit.muted} ${styles.pad}`}>Đang tải danh sách mẻ...</p>}
      {batches?.length === 0 && (
        <p className={`${kit.muted} ${styles.pad}`}>
          {managerView ? 'Không có mẻ nào theo bộ lọc này.' : 'Chưa có mẻ nào. Mở mẻ mới ở bên cạnh.'}
        </p>
      )}
    </>
  )

  const batchFields = (
    <>
      <label className={kit.fl}>
        Ngày chế biến
        <input className={kit.inp} disabled={busy} type="date" value={processedOn} max={localDay(new Date())} onChange={e => setProcessedOn(e.target.value)} />
      </label>
      <label className={kit.fl}>
        Nghệ nhân sao
        <input className={kit.inp} disabled={busy} maxLength={80} value={masterName} onChange={e => setMasterName(e.target.value)} />
      </label>
      <label className={kit.fl}>
        Ca
        <input className={kit.inp} disabled={busy} maxLength={40} value={shift} onChange={e => setShift(e.target.value)} />
      </label>
    </>
  )
  const notesField = (
    <label className={kit.fl}>
      {managerView ? 'Nội dung kế hoạch' : 'Ghi chú'}
      <textarea className={kit.inp} rows={2} maxLength={500} disabled={busy} value={notes} onChange={e => setNotes(e.target.value)}
        placeholder={managerView ? 'Nhập kế hoạch sao sấy (ví dụ: Sao 200 kg chè tươi, thời gian bắt đầu 8h)…' : undefined} />
    </label>
  )
  const openActions = (
    <>
      {formError && <p role="alert" className={styles.error}>{formError}</p>}
      {opened && (
        <p role="status" className={styles.status}>
          Đã mở mẻ {opened.batch_code}. <Link href={`${basePath}/processing/${opened.id}`} className={styles.link}>Mở mẻ này</Link>
        </p>
      )}
      <Button isLoading={busy} onClick={open}>Mở mẻ mới</Button>
    </>
  )

  if (managerView) {
    return (
      <div className={styles.workshop}>
        <section className={styles.planCard} aria-labelledby="plan-title">
          <h2 id="plan-title"><Leaf aria-hidden="true" />Kế hoạch sao sấy</h2>
          <div className={styles.panelBody}>
            {notesField}
            <details>
              <summary>Mở mẻ mới</summary>
              <div className={styles.openFields}>{batchFields}</div>
              {openActions}
            </details>
          </div>
        </section>
        <section aria-labelledby="batch-list-title">
          <h2 id="batch-list-title"><Settings aria-hidden="true" />Chọn lô sản xuất</h2>
          <div className={styles.panelBody}>
            <div className={styles.selectFields}>
              <label className={kit.fl}>
                Chọn mẻ sao sấy
                <select className={kit.inp} disabled={!batches?.length} value={selected?.id ?? ''} onChange={e => setSelectedId(e.target.value)}>
                  <option value="">Chọn mẻ sao sấy</option>
                  {batches?.map(b => <option key={b.id} value={b.id}>{b.batch_code}</option>)}
                </select>
              </label>
              {statusField}
            </div>
            {listState}
            {rows && (selected ? rows : (
              <>
                <p className={kit.muted}>Chưa chọn mẻ sao sấy.</p>
                <details><summary>Danh sách mẻ ({batches?.length})</summary>{rows}</details>
              </>
            ))}
          </div>
        </section>
        <BatchResult key={selected?.id ?? ''} selected={selected} basePath={basePath} />
      </div>
    )
  }

  return (
    <div className={styles.listLayout}>
      <section className={kit.pn} aria-labelledby="batch-list-title">
        <div className={kit.ph}><h2 id="batch-list-title">Các mẻ sao sấy</h2>{statusField}</div>
        {listState}
        {rows}
      </section>
      <section className={kit.pn} aria-labelledby="open-batch-title">
        <div className={kit.ph}><h2 id="open-batch-title">Mở mẻ mới</h2></div>
        <div className={styles.form}>{batchFields}{notesField}{openActions}</div>
      </section>
    </div>
  )
}

function BatchResult({ selected, basePath }: { selected?: BatchView; basePath: string }) {
  const [detail, setDetail] = useState<BatchDetail | null>(null)
  const [error, setError] = useState('')
  const id = selected?.id
  useEffect(() => {
    if (!id) return
    let active = true
    fetchJson<{ data: BatchDetail }>(`/api/processing-batches/${encodeURIComponent(id)}`)
      .then(body => { if (active) setDetail(body.data) })
      .catch(() => { if (active) setError(LOAD_FAILED_MESSAGE) })
    return () => { active = false }
  }, [id])

  const weights = detail?.preview ?? selected
  const batch = detail?.batch ?? selected
  return (
    <section aria-labelledby="batch-result-title">
      <h2 id="batch-result-title"><FileText aria-hidden="true" />Kết quả sao sấy</h2>
      <div className={styles.panelBody}>
        <dl className={styles.resultFacts}>
          <div><dt>Khối lượng đầu vào (búp tươi)</dt><dd>{weights ? `${kg(weights.fresh_kg)} kg` : '—'}</dd></div>
          <div><dt>Khối lượng đầu ra (chè khô)</dt><dd>{weights ? `${kg(weights.dry_kg)} kg` : '—'}</dd></div>
          <div><dt>Hạng chè khô</dt><dd>
            {!selected && '—'}
            {error && <span role="alert" className={styles.error}>{error}</span>}
            {selected && !detail && !error && <span role="status">Đang tải hạng chè…</span>}
            {detail && (detail.outputs.length === 0 ? 'Chưa ghi nhận sản lượng.' : (
              <ul>
                {detail.outputs.map(output => (
                  <li key={output.grade}>{DRY_TEA_GRADE_LABELS[output.grade]} · {kg(output.kg)} kg</li>
                ))}
              </ul>
            ))}
          </dd></div>
        </dl>
        {batch ? (
          <Link className={styles.resultAction} href={`${basePath}/processing/${batch.id}`}>
            <Check aria-hidden="true" />{batch.status === 'OPEN' ? 'Ghi nhận kết quả' : 'Xem kết quả'}
          </Link>
        ) : <Button disabled><Check aria-hidden="true" />Ghi nhận kết quả</Button>}
      </div>
    </section>
  )
}
