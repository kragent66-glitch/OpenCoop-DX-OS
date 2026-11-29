// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

'use client'

import React, { useState } from 'react'
import useSWR from 'swr'
import { AlertTriangle, Ban, Check, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, CircleX, Leaf, Plus, Sprout } from 'lucide-react'
import kit from '@/components/features/dashboard/page-kit.module.css'
import farmer from '@/components/features/farmer-web/kit.module.css'
import styles from './HarvestCalendar.module.css'
import { Button } from '@/components/ui/Button/Button'
import { Modal } from '@/components/ui/Modal'
import { fetchJson, LOAD_FAILED_MESSAGE } from '@/lib/api/fetch-json'
import type { HarvestEvent } from '@/domain/farm/entities/HarvestEvent'
import { ApproveHarvestButton } from './ApproveHarvestButton'
import { WeighingReconciliation } from '@/components/features/weighing/WeighingReconciliation'
import { addDays, dayStart, spansOf, weekBars, weeksOf, type SpanKind } from './calendar-model'

async function fetchCycles(url: string) {
  const body = await fetchJson<{ data: HarvestEvent[] }>(url)
  if (!Array.isArray(body?.data)) throw new Error(LOAD_FAILED_MESSAGE)
  return body.data
}

const KIND: Record<SpanKind, { label: string; icon: typeof Leaf }> = {
  quarantine: { label: 'Cách ly', icon: Ban },
  blocked: { label: 'Hẹn hái khi còn cách ly', icon: AlertTriangle },
  ready: { label: 'Được hái', icon: Leaf },
  harvested: { label: 'Đã hái', icon: Check },
}

const ACTIVITY: Record<string, string> = {
  SOWING: 'Gieo trồng', FERTILIZING: 'Bón phân', SPRAYING: 'Phun thuốc BVTV', IRRIGATION: 'Tưới tiêu', HARVEST: 'Thu hoạch', PRUNING: 'Đốn chè', OTHER: 'Khác',
}

const fullDay = (value: number | string) => new Date(value).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' })

export function HarvestCalendar({ userRole }: { userRole: 'MANAGER' | 'OFFICER' | 'FARMER' }) {
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1))
  const [selectedDay, setSelectedDay] = useState(() => dayStart(new Date()))
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [dialog, setDialog] = useState<'add' | HarvestEvent | null>(null)
  const [cycleId, setCycleId] = useState('')
  const [dateInput, setDateInput] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const isManager = userRole === 'MANAGER'
  const weeks = weeksOf(month.getFullYear(), month.getMonth())
  // A withdrawal period may start before the grid or end after it, so a month is read on both sides.
  const from = new Date(addDays(weeks[0][0], -31)).toISOString()
  const to = new Date(addDays(weeks[weeks.length - 1][6], 32) - 1).toISOString()

  const { data, error, mutate } = useSWR(`/api/schedule/harvest?start_date=${from}&end_date=${to}`, fetchCycles)
  const { data: unscheduled, error: listError, mutate: mutateUnscheduled } = useSWR(isManager ? '/api/schedule/unscheduled' : null, fetchCycles)
  const events = isManager && error ? [] : data ?? []
  const spans = spansOf(events)
  const today = dayStart(new Date())
  const monthStart = month.getTime()
  const monthEnd = dayStart(new Date(month.getFullYear(), month.getMonth() + 1, 0))
  const inMonth = (value: string | null | undefined) => !!value && dayStart(value) >= monthStart && dayStart(value) <= monthEnd
  const stats = [
    { label: 'Lứa trong tháng', value: events.filter(e => inMonth(e.estimatedHarvestDate)).length, icon: isManager ? CircleCheck : Leaf, tone: styles.green },
    { label: 'Thửa cách ly', value: new Set(spans.filter(x => x.kind === 'quarantine' && x.to >= monthStart && x.from <= monthEnd).map(x => x.event.parcelId)).size, icon: isManager ? CircleX : Ban, tone: styles.red },
    { label: 'Lứa đã hái', value: events.filter(e => inMonth(e.harvestedAt)).length, icon: CircleCheck, tone: styles.green },
  ]

  const dayItems = spans.filter(x => x.from <= selectedDay && x.to >= selectedDay)
  const selected = dayItems.find(x => x.key === selectedKey) ?? dayItems[0] ?? null
  const unsafe = dayItems.some(x => x.kind === 'quarantine' || x.kind === 'blocked')

  /** Another month shows today when it is the current one, otherwise its first day. */
  const showMonth = (year: number, index: number) => {
    const first = new Date(year, index, 1)
    const now = new Date()
    setMonth(first)
    setSelectedDay(now.getFullYear() === first.getFullYear() && now.getMonth() === first.getMonth() ? dayStart(now) : first.getTime())
  }
  const choose = (day: number, key: string | null = null) => { setSelectedDay(day); setSelectedKey(key) }

  // yyyy-mm-dd theo giờ máy, cho ô nhập ngày
  const toInputDate = (time: number) => {
    const date = new Date(time)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  }
  const openAdd = (id = '', date = '') => {
    setCycleId(id)
    setDateInput(date)
    setSaveError('')
    setDialog('add')
  }
  const edit = (event: HarvestEvent) => {
    setCycleId(event.cycleId)
    setDateInput(event.estimatedHarvestDate?.split('T')[0] ?? '')
    setSaveError('')
    setDialog(event)
  }

  const canSave = isManager && !!dateInput && !!dialog && (dialog === 'add'
    ? !listError && unscheduled?.some(cycle => cycle.cycleId === cycleId)
    : !error && data?.some(cycle => cycle.cycleId === cycleId && !cycle.harvestedAt))

  async function saveDate(e: React.FormEvent) {
    e.preventDefault()
    if (!canSave || saving) return
    setSaving(true)
    setSaveError('')
    try {
      const res = await fetch(`/api/schedule/harvest/${cycleId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ estimated_harvest_date: new Date(dateInput).toISOString() }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        setSaveError(body?.error?.message || 'Không thể lưu lịch thu hái. Vui lòng thử lại.')
        return
      }
      setDialog(null)
      void mutate()
      void mutateUnscheduled()
    } catch {
      setSaveError('Không thể kết nối để lưu lịch thu hái. Vui lòng thử lại.')
    } finally {
      setSaving(false)
    }
  }

  const listMessage = listError ? 'Không thể tải danh sách chưa xếp lịch.' : !unscheduled
    ? 'Đang tải danh sách chưa xếp lịch…' : unscheduled.length === 0 ? 'Thửa nào cũng đã có lịch.' : null

  return (
    <div className={`${kit.page} ${styles.page} ${isManager ? styles.manager : ''}`}>
      <div className={styles.top}>
        <div>
          <h1>Lịch thu hái</h1>
          <p>{isManager ? 'Theo dõi và quản lý lịch thu hái chè, nắm kế hoạch thu hoạch theo từng vùng trồng.' : 'Theo dõi ngày hái của từng thửa, tránh thu hái trong thời gian cách ly.'}</p>
        </div>
      </div>

      <div className={styles.layout}>
        <div className={styles.main}>
          <dl className={styles.stats}>
            {stats.map(({ label, value, icon: Icon, tone }) => (
              <div key={label}>
                <span className={tone}><Icon size={20} aria-hidden="true" /></span>
                <dd>{isManager && (!data || error) ? '—' : value}</dd>
                <dt>{label}</dt>
              </div>
            ))}
          </dl>

          {isManager && (
            <div className={styles.addSlot}>
              <Button onClick={() => openAdd()}><Plus size={18} aria-hidden="true" />Thêm lịch thu hái</Button>
            </div>
          )}
          <div className={styles.calendar}>
            <div className={styles.header}>
              <button type="button" className={styles.nav} onClick={() => showMonth(month.getFullYear(), month.getMonth() - 1)} aria-label="Tháng trước"><ChevronLeft size={16} aria-hidden="true" /></button>
              <h2>Tháng {month.getMonth() + 1}, {month.getFullYear()}</h2>
              <button type="button" className={styles.nav} onClick={() => showMonth(month.getFullYear(), month.getMonth() + 1)} aria-label="Tháng sau"><ChevronRight size={16} aria-hidden="true" /></button>
              <button type="button" className={styles.todayButton} onClick={() => showMonth(new Date().getFullYear(), new Date().getMonth())}>Hôm nay</button>
              <ul className={styles.legend} aria-label="Chú thích">
                <li><i className={styles.ready} />Được hái</li>
                <li><i className={styles.quarantine} />Cách ly</li>
                {isManager && <li><i className={styles.blocked} />{KIND.blocked.label}</li>}
                <li><i className={styles.harvested} />Đã hái</li>
              </ul>
            </div>

            <div className={styles.scroll}>
              <div className={styles.grid}>
                <div className={styles.weekdays}>
                  {['Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy', 'Chủ Nhật'].map(day => <span key={day}>{day}</span>)}
                </div>
                {weeks.map(week => {
                  const bars = weekBars(week, spans)
                  const rows = Math.max(0, ...bars.map(bar => bar.row)) + 1
                  return (
                  <div key={week[0]} className={styles.week}>
                    {week.map((day, index) => {
                      const date = new Date(day)
                      return (
                        <div key={day} style={{ gridColumn: index + 1, gridRow: `1 / span ${rows}` }}
                          className={`${styles.cell} ${date.getMonth() !== month.getMonth() ? styles.outside : ''} ${day === selectedDay ? styles.selected : ''}`}
                          onClick={() => choose(day)}>
                          <button type="button" className={`${styles.date} ${day === today ? styles.today : ''}`} aria-pressed={day === selectedDay} aria-label={`Ngày ${date.getDate()}/${date.getMonth() + 1}`}>{date.getDate()}</button>
                        </div>
                      )
                    })}
                    {bars.map(({ span, column, width, row }) => {
                      const Icon = KIND[span.kind].icon
                      return (
                        <button key={span.key} type="button" className={`${styles.bar} ${styles[span.kind]}`}
                          style={{ gridColumn: `${column} / span ${width}`, gridRow: row + 1 }}
                          title={`${span.event.parcelName} · ${KIND[span.kind].label}`}
                          aria-label={isManager ? `${span.event.parcelName} · ${KIND[span.kind].label}` : undefined}
                          onClick={() => choose(Math.max(span.from, week[0]), span.key)}>
                          <Icon size={12} aria-hidden="true" />
                          <span>{span.event.parcelName}</span>
                        </button>
                      )
                    })}
                  </div>
                  )
                })}
              </div>
            </div>
          </div>
        </div>

        <section className={styles.panel} aria-label="Chi tiết ngày">
          <h2>Chi tiết ngày {fullDay(selectedDay)}</h2>
          {unsafe && (
            <p className={styles.warning}><CircleAlert size={18} aria-hidden="true" />Có thửa đang trong thời gian cách ly, không được thu hái.</p>
          )}
          <h3>Lịch thu hái trong ngày</h3>
          {isManager && error ? (
            <p role="alert" className={styles.error}>Không thể tải lịch thu hái.</p>
          ) : isManager && !data ? (
            <p role="status" className={styles.muted}>Đang tải lịch thu hái…</p>
          ) : dayItems.length === 0 ? (
            <p className={styles.muted}>Ngày này chưa có lịch thu hoạch.</p>
          ) : (
            <ul className={styles.items}>
              {dayItems.map(item => {
                const Icon = KIND[item.kind].icon
                return (
                  <li key={item.key}>
                    <button type="button" className={styles[item.kind]} aria-pressed={item.key === selected?.key} onClick={() => setSelectedKey(item.key)}>
                      <Icon size={16} aria-hidden="true" />
                      <strong>{item.event.parcelName}</strong>
                      <span>{KIND[item.kind].label}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}

          {selected && (
            <>
              <h3>Thông tin lứa {selected.event.parcelName}</h3>
              <dl className={styles.rows}>
                <div><dt>Nông hộ</dt><dd>{selected.event.householdName}</dd></div>
                <div><dt>Giống chè</dt><dd>{selected.event.cropType}</dd></div>
                {selected.event.estimatedHarvestDate && <div><dt>Ngày hái dự kiến</dt><dd>{fullDay(selected.event.estimatedHarvestDate)}</dd></div>}
                {selected.event.estimatedYieldKg ? <div><dt>Sản lượng dự kiến</dt><dd>{selected.event.estimatedYieldKg.toLocaleString('vi-VN')} kg</dd></div> : null}
                {selected.event.treatment && (
                  <>
                    <div><dt>Loại xử lý</dt><dd>{ACTIVITY[selected.event.treatment.activity] ?? selected.event.treatment.activity}{selected.event.treatment.product ? ` · ${selected.event.treatment.product}` : ''}</dd></div>
                    {selected.event.treatment.date && <div><dt>Ngày xử lý</dt><dd>{fullDay(selected.event.treatment.date)}</dd></div>}
                    {selected.event.treatment.withdrawalDays != null && <div><dt>Thời gian cách ly</dt><dd>{selected.event.treatment.withdrawalDays} ngày</dd></div>}
                  </>
                )}
                {selected.event.safeHarvestDate && <div><dt>Ngày được hái</dt><dd>{fullDay(selected.event.safeHarvestDate)}</dd></div>}
              </dl>
              {userRole !== 'FARMER' && selected.event.harvestedAt && <WeighingReconciliation cycleId={selected.event.cycleId} />}
              {isManager && !selected.event.harvestedAt && <Button variant="secondary" onClick={() => edit(selected.event)}>Đổi ngày</Button>}
              {userRole !== 'FARMER' && selected.event.parcelStatus === 'TENDING' && !selected.event.harvestedAt && (
                <ApproveHarvestButton parcelId={selected.event.parcelId} parcelCode={selected.event.parcelName ?? ''}
                  canApprove={!!selected.event.canApprove} safeHarvestDate={selected.event.safeHarvestDate}
                  onDone={() => { mutate(); mutateUnscheduled() }} />
              )}
            </>
          )}
          {isManager && <Button variant="secondary" onClick={() => openAdd('', toInputDate(selectedDay))}><Plus size={16} aria-hidden="true" />Thêm lứa hái cho ngày này</Button>}
          {isManager && data && !error && !dayItems.length && <div className={styles.basket} aria-hidden="true" />}
        </section>
      </div>

      {isManager && (
        <section className={`${farmer.pn} ${styles.queue}`} aria-label="Chưa xếp lịch">
          <div className={farmer.ph}>
            <span className={styles.sprout}><Sprout size={16} aria-hidden="true" /></span>
            <h2>Chưa xếp lịch</h2>
            {unscheduled && !listError && <span className={`${farmer.tag} ${farmer.wt}`}>{unscheduled.length} thửa</span>}
          </div>
          {listMessage ? (
            <p role={listError ? 'alert' : 'status'} className={listError ? styles.error : styles.muted}>{listMessage}</p>
          ) : (
            <ul className={farmer.list}>
              {unscheduled?.map(cycle => (
                <li key={cycle.cycleId} className={farmer.row}>
                  <span className={styles.sprout}><Sprout size={20} aria-hidden="true" /></span>
                  <span className={farmer.grow}>
                    <strong>{cycle.parcelName} · {cycle.householdName}</strong>
                    <br />
                    <span className={farmer.muted}>{cycle.cropType}</span>
                  </span>
                  <button type="button" className={farmer.btn2} aria-label={`Xếp lịch cho ${cycle.parcelName}`} onClick={() => openAdd(cycle.cycleId)}>
                    Xếp lịch
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {isManager && (
        <Modal isOpen={dialog !== null} onClose={() => { if (!saving) setDialog(null) }}
          title={dialog === 'add' ? 'Thêm lịch thu hoạch mới' : 'Điều chỉnh ngày thu hoạch'} size="sm">
          <form className={styles.form} onSubmit={saveDate}>
            {dialog === 'add' ? (
              <>
                <label className={farmer.fl}>Chọn nương chè (đang canh tác)
                  <select className={farmer.inp} value={cycleId} onChange={e => setCycleId(e.target.value)} disabled={saving || !!listMessage} required>
                    <option value="">-- Chọn nương chè --</option>
                    {unscheduled?.map(cycle => (
                      <option key={cycle.cycleId} value={cycle.cycleId}>{cycle.parcelName} - Hộ: {cycle.householdName} ({cycle.cropType})</option>
                    ))}
                  </select>
                </label>
                {listMessage && <p role={listError ? 'alert' : 'status'} className={listError ? styles.error : styles.muted}>{listMessage}</p>}
              </>
            ) : dialog && <p>Thửa: {dialog.parcelName} · Hộ: {dialog.householdName}</p>}
            <label className={farmer.fl}>{dialog === 'add' ? 'Ngày dự kiến thu hoạch' : 'Ngày dự kiến mới'}
              <input className={farmer.inp} type="date" value={dateInput} onChange={e => setDateInput(e.target.value)} disabled={saving} required />
            </label>
            {dialog && dialog !== 'add' && dialog.safeHarvestDate && (
              <p className={styles.warning}><AlertTriangle size={16} aria-hidden="true" />Ngày an toàn: {fullDay(dialog.safeHarvestDate)}</p>
            )}
            {saveError && <p role="alert" className={styles.error}>{saveError}</p>}
            <div className={styles.modalActions}>
              <Button variant="secondary" disabled={saving} onClick={() => setDialog(null)}>Hủy</Button>
              <Button type="submit" disabled={!canSave} isLoading={saving}>{dialog === 'add' ? 'Lưu lịch' : 'Cập nhật'}</Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  )
}
