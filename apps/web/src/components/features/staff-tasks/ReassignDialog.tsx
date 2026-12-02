// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

'use client'

import React, { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import kit from '@/components/features/farmer-web/kit.module.css'
import { fetchJson } from '@/lib/api/fetch-json'
import styles from './staff-tasks.module.css'
import type { AssigneeOption, StaffTaskItem } from './types'

const ASSIGNEES_FAILED = 'Chưa lấy được danh sách cán bộ. Vui lòng thử lại sau.'

/** Pick a cooperative member with a web account and give the task to them. `onSubmit` rejects with a message to show. */
export function ReassignDialog({ task, onClose, onSubmit }: { task: StaffTaskItem; onClose: () => void; onSubmit: (assigneeRef: string) => Promise<string | null> }) {
  const [options, setOptions] = useState<AssigneeOption[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [choice, setChoice] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    fetchJson<{ assignees: AssigneeOption[] }>('/api/staff-tasks/assignees')
      .then((body) => active && setOptions(body.assignees.filter((a) => a.ref !== task.assignee_ref)))
      .catch(() => active && setLoadError(true))
    return () => {
      active = false
    }
  }, [task.assignee_ref])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!choice || busy) return
    setBusy(true)
    setError('')
    const failure = await onSubmit(choice)
    setBusy(false)
    if (failure) setError(failure)
  }

  return (
    <Modal isOpen onClose={onClose} title="Giao lại việc" size="sm">
      <form className={styles.dialog} onSubmit={submit}>
        <p className={styles.hint}>{task.title_vi}</p>
        <p className={styles.hint}>Chỉ giao lại cho cán bộ có tài khoản web.</p>
        {loadError && <p role="alert" className={styles.error}>{ASSIGNEES_FAILED}</p>}
        {!loadError && options === null && <p role="status" className={styles.hint}>Đang tải danh sách...</p>}
        {options && (
          <label className={kit.fl}>
            Người nhận
            <select className={`${kit.inp} ${styles.select}`} value={choice} onChange={(e) => setChoice(e.target.value)}>
              <option value="">Chọn người nhận</option>
              {options.map((o) => (
                <option key={o.ref} value={o.ref}>{o.name}{o.role === 'manager' ? ' (trưởng HTX)' : ''}</option>
              ))}
            </select>
          </label>
        )}
        {error && <p role="alert" className={styles.error}>{error}</p>}
        <div className={styles.dialogActions}>
          <Button variant="secondary" size="sm" onClick={onClose} disabled={busy}>Hủy</Button>
          <Button type="submit" size="sm" disabled={!choice} isLoading={busy}>Giao lại</Button>
        </div>
      </form>
    </Modal>
  )
}
