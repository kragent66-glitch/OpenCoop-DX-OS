// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

'use client'

import React, { useEffect, useRef, useState } from 'react'
import { Coins, Tag } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import kit from '@/components/features/farmer-web/kit.module.css'
import { fetchJson, LOAD_FAILED_MESSAGE } from '@/lib/api/fetch-json'
import { clockVn, dayMonth, money } from '@/lib/weighing/format'
import styles from './weighing.module.css'

export interface LeafPriceRow {
  grade_id: string
  grade_name: string
  price_vnd_per_kg: number | null
  yesterday_vnd_per_kg: number | null
  /** YYYY-MM-DD of `yesterday_vnd_per_kg`: the latest price before today, possibly days old. */
  prior_date: string | null
}

export interface TodayLeafPrices {
  date: string
  published_at: string | null
  prices: LeafPriceRow[]
}

const MAX_PRICE_VND = 10_000_000
const CARRY_LABEL = 'Giữ nguyên giá kỳ trước cho hôm nay'

/** The day before a YYYY-MM-DD day, in the same format. */
const dayBefore = (ymd: string) => {
  const date = new Date(`${ymd}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}

/** Each grade's box starts at today's price, or the last published one when today is not published yet. */
const startingValues = (prices: LeafPriceRow[]) =>
  Object.fromEntries(prices.map(p => [p.grade_id, String(p.price_vnd_per_kg ?? p.yesterday_vnd_per_kg ?? '')]))

interface Props {
  /** Bumped by the grade section, so a renamed, added or hidden grade shows up here at once. */
  revision: number
}

export function LeafPriceBoard({ revision }: Props) {
  const [today, setToday] = useState<TodayLeafPrices | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [selectedGradeId, setSelectedGradeId] = useState('')
  const priceInput = useRef<HTMLInputElement>(null)
  const [loadError, setLoadError] = useState('')
  const [formError, setFormError] = useState('')
  const [publishing, setPublishing] = useState(false)
  const [carryOpen, setCarryOpen] = useState(false)

  useEffect(() => {
    let active = true
    fetchJson<{ data: TodayLeafPrices }>('/api/leaf-prices/today')
      .then(body => {
        if (!active) return
        setToday(body.data)
        setValues(startingValues(body.data.prices))
        setLoadError('')
      })
      .catch(() => { if (active) setLoadError(LOAD_FAILED_MESSAGE) })
    return () => { active = false }
  }, [revision])

  /** The one write path: PUT of today's prices, the same publish as the button below. */
  async function sendPrices(prices: { grade_id: string; price_vnd_per_kg: number }[]) {
    setPublishing(true)
    try {
      const res = await fetch('/api/leaf-prices/today', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prices }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { setFormError(body?.error?.message || 'Không công bố được giá. Vui lòng thử lại.'); return }
      setToday(body.data)
      setValues(startingValues(body.data.prices))
    } catch {
      setFormError('Lỗi kết nối máy chủ.')
    } finally {
      setPublishing(false)
    }
  }

  async function publish() {
    if (!today) return
    for (const row of today.prices) {
      const n = Number(values[row.grade_id])
      if (!Number.isInteger(n) || n < 1 || n > MAX_PRICE_VND) {
        setSelectedGradeId(row.grade_id)
        priceInput.current?.focus()
        setFormError(`Nhập giá hợp lệ (từ 1 đến ${MAX_PRICE_VND.toLocaleString('vi-VN')} đ/kg) cho ${row.grade_name}.`)
        return
      }
    }
    setFormError('')
    await sendPrices(today.prices.map(p => ({ grade_id: p.grade_id, price_vnd_per_kg: Number(values[p.grade_id]) })))
  }

  // Only grades not priced yet today are carried; a price the manager already set today is never overwritten.
  const carryRows = today?.prices.filter(p => p.price_vnd_per_kg === null && p.yesterday_vnd_per_kg !== null) ?? []
  const noPriorRows = today?.prices.filter(p => p.price_vnd_per_kg === null && p.yesterday_vnd_per_kg === null) ?? []

  async function confirmCarryForward() {
    setCarryOpen(false)
    setFormError('')
    await sendPrices(carryRows.map(p => ({ grade_id: p.grade_id, price_vnd_per_kg: p.yesterday_vnd_per_kg as number })))
  }

  if (loadError) return <p role="alert" className={styles.error}>{loadError}</p>
  if (!today) return <p className={kit.muted}>Đang tải...</p>

  const selected = today.prices.find(p => p.grade_id === selectedGradeId) ?? today.prices[0]

  return (
    <section className={kit.pn} aria-labelledby="leaf-price-title">
      <header className={kit.ph}><h2 id="leaf-price-title"><Tag aria-hidden="true" /> Biểu thu mua hôm nay</h2></header>
      {selected ? (
        <div className={styles.priceRow}>
          <label className={`${kit.fl} ${styles.priceName}`}>
            Loại chè
            <select className={kit.inp} value={selected.grade_id} disabled={publishing}
              onChange={e => setSelectedGradeId(e.target.value)}>
              {today.prices.map(p => <option key={p.grade_id} value={p.grade_id}>{p.grade_name}</option>)}
            </select>
          </label>
          <label className={`${kit.fl} ${styles.priceInput}`}>
            Giá hôm nay (đ/kg)
            <input ref={priceInput} className={kit.inp} type="number" inputMode="numeric" min={1} max={MAX_PRICE_VND} step={1}
              value={values[selected.grade_id] ?? ''} disabled={publishing}
              onChange={e => {
                const value = e.target.value
                setValues(prev => ({ ...prev, [selected.grade_id]: value }))
              }} />
          </label>
          {selected.yesterday_vnd_per_kg != null && (
            <small className={kit.muted}>
              {!selected.prior_date || selected.prior_date === dayBefore(today.date)
                ? `Hôm qua: ${money(selected.yesterday_vnd_per_kg)} đ/kg`
                : `Kỳ trước ${dayMonth(selected.prior_date)}: ${money(selected.yesterday_vnd_per_kg)} đ/kg`}
            </small>
          )}
        </div>
      ) : (
        <p className={`${kit.muted} ${styles.pad}`}>Chưa có phẩm cấp nào. Thêm phẩm cấp ở phần bên dưới.</p>
      )}
      <footer className={styles.publishBar}>
        <p className={kit.muted}>Giá áp dụng từ: Hôm nay</p>
        {formError && <p role="alert" className={styles.error}>{formError}</p>}
        {today.published_at && !formError && <p role="status" className={styles.status}>Đã công bố lúc {clockVn(today.published_at)}</p>}
        {carryOpen && (
          <div role="group" aria-label="Xác nhận giữ giá kỳ trước" className={styles.carryConfirm}>
            <p>{`Giữ giá kỳ trước cho ${carryRows.length} phẩm cấp: ${carryRows.map(p => `${p.grade_name} ${money(p.yesterday_vnd_per_kg as number)} đ/kg (kỳ trước ${dayMonth(p.prior_date as string)})`).join('; ')}.`}</p>
            {noPriorRows.length > 0 && (
              <p>Chưa có giá kỳ trước cho: {noPriorRows.map(p => p.grade_name).join(', ')}. Các phẩm cấp này để trống.</p>
            )}
            <div className={styles.carryActions}>
              <Button isLoading={publishing} onClick={confirmCarryForward}>Xác nhận giữ giá</Button>
              <Button variant="secondary" disabled={publishing} onClick={() => setCarryOpen(false)}>Huỷ</Button>
            </div>
          </div>
        )}
        <div className={styles.carryActions}>
          <Button variant="secondary" disabled={publishing || carryRows.length === 0 || carryOpen} onClick={() => { setFormError(''); setCarryOpen(true) }}>{CARRY_LABEL}</Button>
          <Button size="lg" isLoading={publishing} disabled={today.prices.length === 0} onClick={publish}><Coins aria-hidden="true" /> Công bố giá hôm nay</Button>
        </div>
      </footer>
    </section>
  )
}
