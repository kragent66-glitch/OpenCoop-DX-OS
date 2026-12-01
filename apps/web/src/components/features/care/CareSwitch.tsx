// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

'use client'

import React, { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { fetchJson, LOAD_FAILED_MESSAGE } from '@/lib/api/fetch-json'
import styles from './care.module.css'

const CARE_SETTING_URL = '/api/agent/settings/care'
const SAVE_FAILED_MESSAGE = 'Không thể lưu cài đặt. Vui lòng thử lại.'

interface CareSetting {
  enabled: boolean
  can_edit: boolean
}

/** The customer-care switch on the AI settings page: the manager turns it on or off, an officer sees it read-only. */
export function CareSwitch() {
  const [care, setCare] = useState<CareSetting | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  useEffect(() => {
    fetchJson<{ data: CareSetting }>(CARE_SETTING_URL)
      .then((body) => setCare(body.data))
      .catch(() => setLoadFailed(true))
  }, [])

  async function save(enabled: boolean) {
    setSaving(true)
    setSaveError('')
    try {
      const response = await fetch(CARE_SETTING_URL, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      })
      const json = await response.json().catch(() => ({}))
      if (!response.ok) {
        setSaveError(json?.error?.message || SAVE_FAILED_MESSAGE)
        return
      }
      setCare((current) => (current ? { ...current, enabled: json.data.enabled } : current))
      toast.success(enabled ? 'Đã bật tư vấn khách hàng bằng AI' : 'Đã tắt tư vấn khách hàng bằng AI')
    } catch {
      setSaveError(SAVE_FAILED_MESSAGE)
    } finally {
      setSaving(false)
    }
  }

  // Same 960 px column as the agent settings around it, so the switch lines up under the page heading.
  if (loadFailed) return <div className={styles.careWrap}><p role="alert" className={styles.error}>{LOAD_FAILED_MESSAGE}</p></div>
  if (!care) return <div className={styles.careWrap}><p role="status" className={styles.empty}>Đang tải cài đặt tư vấn…</p></div>

  return (
    <div className={styles.careWrap}>
      <section className={styles.careSection} aria-labelledby="care-switch-heading">
        <h2 id="care-switch-heading" className={styles.careHeading}>Khách hàng</h2>
        <div className={styles.careRow}>
          <label className={styles.careToggle}>
            <input
              type="checkbox"
              role="switch"
              checked={care.enabled}
              disabled={!care.can_edit || saving}
              aria-describedby="care-switch-hint"
              onChange={(e) => save(e.target.checked)}
            />
            <span>Tư vấn khách hàng bằng AI</span>
          </label>
          <span className={styles.careState}>{care.enabled ? 'Đang bật' : 'Đang tắt'}</span>
        </div>
        <p id="care-switch-hint" className={styles.note}>
          Khi bật, AI trả lời khách trên Telegram theo thông tin của HTX và chuyển cho cán bộ khi cần.
        </p>
        {!care.can_edit && <p className={styles.note}>Chỉ trưởng HTX bật hoặc tắt.</p>}
        {saveError && <p role="alert" className={styles.error}>{saveError}</p>}
      </section>
    </div>
  )
}
