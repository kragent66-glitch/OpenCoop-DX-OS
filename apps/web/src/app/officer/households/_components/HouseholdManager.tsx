// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

'use client'

import { PageHeader } from '@/components/ui/PageHeader'
import { Users, Layers, Sprout, LandPlot } from 'lucide-react'
import { FilteredCards } from '@/components/features/officer-web/FilteredCards'
import React, { useEffect, useState, useCallback } from 'react'
import Link from 'next/link'
import { ArrowRight, Phone, MapPin } from 'lucide-react'
import styles from '../households.module.css'
import { fetchJson } from '@/lib/api/fetch-json'

interface HouseholdSummary {
  id: string
  household_code: string
  name: string
  phone: string
  address: string | null
  parcel_count: number
  total_area_ha: number
  keycloak_user_id?: string | null
}

const PHONE_LOCK_NOTE = 'Hộ này đã nối tài khoản; số điện thoại là khoá nối nên không đổi được'

/** `tea` shows parcels, area and the detail link; every other cooperative gets the shared household list only. */
export function HouseholdManager({ tea, role }: { tea: boolean; role: 'manager' | 'officer' }) {
  const [households, setHouseholds] = useState<HouseholdSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)

  // Form state
  const [ownerName, setOwnerName] = useState('')
  const [phone, setPhone] = useState('')
  const [address, setAddress] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [loadFailed, setLoadFailed] = useState(false)

  // Inline edit state: one household at a time
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editForm, setEditForm] = useState({ owner_name: '', phone: '', address: '' })
  const [editSubmitting, setEditSubmitting] = useState(false)
  const [editError, setEditError] = useState('')

  const fetchHouseholds = useCallback(() => {
    setLoading(true)
    fetchJson<{ data?: HouseholdSummary[] }>('/api/farm/households')
      .then(j => { setHouseholds(j.data || []); setLoadFailed(false) })
      .catch(() => { setHouseholds([]); setLoadFailed(true) })
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => { fetchHouseholds() }, [fetchHouseholds])

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    setSubmitting(true)
    setError('')

    const body = {
      household_code: phone, // use phone as code for simplicity
      owner_name: ownerName,
      phone,
      address: address || undefined,
    }

    try {
      const res = await fetch('/api/farm/households', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error(err?.error?.message || 'Lỗi tạo nông hộ')
      }
      setOwnerName('')
      setPhone('')
      setAddress('')
      setShowForm(false)
      fetchHouseholds()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Lỗi không xác định')
    } finally {
      setSubmitting(false)
    }
  }

  function startEdit(h: HouseholdSummary) {
    setEditingId(h.id)
    setEditForm({ owner_name: h.name, phone: h.phone, address: h.address ?? '' })
    setEditError('')
  }

  function cancelEdit() {
    setEditingId(null)
    setEditError('')
  }

  async function handleEdit(e: React.FormEvent, h: HouseholdSummary) {
    e.preventDefault()
    setEditSubmitting(true)
    setEditError('')

    // A linked household's phone is its key to the account, so it is not sent at all.
    const locked = Boolean(h.keycloak_user_id)
    const body = locked
      ? { owner_name: editForm.owner_name, address: editForm.address }
      : { owner_name: editForm.owner_name, phone: editForm.phone, address: editForm.address }

    try {
      const res = await fetch(`/api/farm/households/${h.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error(err?.error?.message || 'Lỗi cập nhật nông hộ')
      }
      setEditingId(null)
      fetchHouseholds()
    } catch (err: unknown) {
      setEditError(err instanceof Error ? err.message : 'Lỗi không xác định')
    } finally {
      setEditSubmitting(false)
    }
  }

  const hectares = (value: number) => value.toLocaleString('vi-VN', { maximumFractionDigits: 2 })
  const totalArea = households.reduce((sum, h) => sum + h.total_area_ha, 0)

  const figures = tea
    ? [
        { label: 'Tổng số nông hộ', value: households.length, icon: <Users /> },
        { label: 'Tổng số thửa', value: households.reduce((sum, h) => sum + h.parcel_count, 0), icon: <LandPlot />, sort: 'parcels' },
        { label: 'Tổng diện tích', value: `${hectares(totalArea)} ha`, icon: <Layers />, sort: 'area' },
      ]
    : [{ label: 'Tổng số nông hộ', value: households.length, icon: <Users /> }]

  return (
    <div className={styles.container}>
      <PageHeader
        icon={<Users size={28} />}
        title="Quản lý Nông hộ"
        description={tea ? 'Hộ thành viên, liên hệ và thửa đất đang phụ trách' : 'Hộ thành viên và liên hệ. Ứng dụng ngành gắn khối vườn, ao, ruộng vào hộ.'}
        actions={!showForm ? <button type="button" className={styles.createBtn} onClick={() => setShowForm(true)}>+ Thêm nông hộ</button> : undefined}
      />


      {showForm && (
        <form className={styles.formCard} onSubmit={handleCreate}>
          <h3 className={styles.formTitle}>Thêm nông hộ mới</h3>
          {error && <p className="text-danger text-sm mb-3">{error}</p>}
          <div className={styles.formRow}>
            <div className={styles.formGroup}>
              <label className={styles.formLabel}>Tên chủ hộ *</label>
              <input className={styles.formInput} value={ownerName} onChange={e => setOwnerName(e.target.value)} placeholder="Nguyễn Văn A" required />
            </div>
            <div className={styles.formGroup}>
              <label className={styles.formLabel}>Số điện thoại *</label>
              <input className={styles.formInput} value={phone} onChange={e => setPhone(e.target.value)} placeholder="0901234567" required />
            </div>
          </div>
          <div className={styles.formGroup}>
            <label className={styles.formLabel}>Địa chỉ</label>
            <input className={styles.formInput} value={address} onChange={e => setAddress(e.target.value)} placeholder="Xã ABC, Huyện XYZ" />
          </div>
          <div className={styles.formActions}>
            <button type="button" className={styles.cancelBtn} onClick={() => { setShowForm(false); setError('') }}>Hủy</button>
            <button type="submit" className={styles.submitBtn} disabled={submitting}>
              {submitting ? 'Đang tạo...' : 'Tạo nông hộ'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className={styles.empty}>Đang tải...</div>
      ) : loadFailed ? (
        <div className={styles.empty}>Không thể tải danh sách nông hộ. Vui lòng thử lại sau.</div>
      ) : households.length === 0 ? (
        <div className={styles.empty}>Chưa có nông hộ nào. Hãy thêm nông hộ đầu tiên!</div>
      ) : null}

      {!loading && !loadFailed && (
        <FilteredCards
          className={styles.grid}
          figures={figures}
          cards={households.map(h => {
            const locked = Boolean(h.keycloak_user_id)
            const editing = editingId === h.id
            return {
              key: h.id,
              rank: { parcels: h.parcel_count, area: h.total_area_ha },
              node: (
              <article className={styles.card}>
                <div className={styles.cardHead}>
                  <span className={styles.mark} aria-hidden="true">{h.name.trim().split(/\s+/).slice(-2).map(word => word[0]).join('').toUpperCase()}</span>
                  <div className={styles.headText}>
                    <span className={styles.cardName}>{h.name}</span>
                    <div className={styles.cardMeta}>
                      <span><Phone size={13} aria-hidden="true" /> {h.phone}</span>
                      {h.address && <span title={h.address}><MapPin size={13} aria-hidden="true" /> <span className={styles.address}>{h.address}</span></span>}
                    </div>
                  </div>
                </div>

                {editing ? (
                  <form className={styles.editForm} aria-label={`Sửa thông tin ${h.name}`} onSubmit={e => handleEdit(e, h)}>
                    {editError && <p role="alert" className={styles.formError}>{editError}</p>}
                    <div className={styles.formGroup}>
                      <label className={styles.formLabel} htmlFor={`household-${h.id}-owner`}>Tên chủ hộ *</label>
                      <input id={`household-${h.id}-owner`} className={styles.formInput} value={editForm.owner_name} required
                        onChange={e => setEditForm({ ...editForm, owner_name: e.target.value })} />
                    </div>
                    <div className={styles.formGroup}>
                      <label className={styles.formLabel} htmlFor={`household-${h.id}-phone`}>Số điện thoại *</label>
                      <input id={`household-${h.id}-phone`} className={styles.formInput} value={editForm.phone} disabled={locked} required={!locked}
                        aria-describedby={locked ? `household-${h.id}-lock` : undefined}
                        onChange={e => setEditForm({ ...editForm, phone: e.target.value })} />
                      {locked && <p id={`household-${h.id}-lock`} className={styles.lockNote}>{PHONE_LOCK_NOTE}</p>}
                    </div>
                    <div className={styles.formGroup}>
                      <label className={styles.formLabel} htmlFor={`household-${h.id}-address`}>Địa chỉ</label>
                      <input id={`household-${h.id}-address`} className={styles.formInput} value={editForm.address}
                        onChange={e => setEditForm({ ...editForm, address: e.target.value })} />
                    </div>
                    <div className={styles.formActions}>
                      <button type="button" className={styles.cancelBtn} onClick={cancelEdit}>Hủy</button>
                      <button type="submit" className={styles.submitBtn} disabled={editSubmitting}>
                        {editSubmitting ? 'Đang lưu...' : 'Lưu'}
                      </button>
                    </div>
                  </form>
                ) : (
                  <>
                    {tea && (
                      <dl className={styles.facts}>
                        <div><Layers size={15} aria-hidden="true" /><dt>Số thửa</dt><dd>{h.parcel_count}</dd></div>
                        <div><Sprout size={15} aria-hidden="true" /><dt>Diện tích</dt><dd>{hectares(h.total_area_ha)} ha</dd></div>
                      </dl>
                    )}
                    {tea && totalArea > 0 && (
                      <div className={styles.share}>
                        <progress value={h.total_area_ha} max={totalArea} aria-label={`Phần diện tích của ${h.name} trong HTX`} />
                        <span>{Math.round((h.total_area_ha / totalArea) * 100)}% diện tích HTX</span>
                      </div>
                    )}
                    <div className={styles.cardActions}>
                      {/* One edit at a time: the open form is saved or cancelled first, so no unsaved change is dropped. */}
                      <button type="button" className={styles.editBtn} disabled={editingId !== null} onClick={() => startEdit(h)}>Sửa</button>
                    </div>
                    {tea && (
                      <Link href={`/${role}/households/${h.id}`} className={styles.cardLink}>
                        Xem chi tiết <span className={styles.go} aria-hidden="true"><ArrowRight size={14} /></span>
                      </Link>
                    )}
                  </>
                )}
              </article>
              ),
            }
          })}
        />
      )}
    </div>
  )
}
