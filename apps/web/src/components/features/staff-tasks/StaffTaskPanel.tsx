// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

'use client'

import Link from 'next/link'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { SegmentedFilter } from '@/components/ui/SegmentedFilter'
import kit from '@/components/features/farmer-web/kit.module.css'
import { fetchJson, LOAD_FAILED_MESSAGE } from '@/lib/api/fetch-json'
import { ReassignDialog } from './ReassignDialog'
import { formatDueDate, isOverdue, sourceLabel, STATUS_LABEL } from './task-format'
import styles from './staff-tasks.module.css'
import type { StaffTaskItem, TaskStatus } from './types'

const ACTION_FAILED = 'Không thực hiện được. Vui lòng thử lại.'
const STALE_MESSAGE = 'Việc vừa được cập nhật ở nơi khác. Đã tải lại danh sách.'
const PILL_CLASS: Record<TaskStatus, string> = { open: styles.pillOpen, in_progress: styles.pillProgress, done: styles.pillDone }

type Scope = 'mine' | 'all'
type View = 'active' | 'done'

const localToday = (): string => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

async function errorMessage(response: Response): Promise<string> {
  const json = await response.json().catch(() => null)
  return json?.error?.message || ACTION_FAILED
}

/** The tasks of the signed-in officer or manager (a manager can also look at the whole cooperative). */
export function StaffTaskPanel({ role, viewerId }: { role: 'manager' | 'officer'; viewerId: string }) {
  const [scope, setScope] = useState<Scope>('mine')
  const [view, setView] = useState<View>('active')
  const [tasks, setTasks] = useState<StaffTaskItem[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [retryKey, setRetryKey] = useState(0)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null)
  const [notice, setNotice] = useState('')
  const latest = useRef(0)
  const [reassigning, setReassigning] = useState<StaffTaskItem | null>(null)
  const isManager = role === 'manager'
  const today = localToday()

  const load = useCallback(() => {
    const status = view === 'active' ? 'open,in_progress' : 'done'
    return fetchJson<{ tasks: StaffTaskItem[] }>(`/api/staff-tasks?scope=${scope}&status=${status}`)
  }, [scope, view])

  // Only the newest request may change the list: a slower answer for an earlier scope or status is dropped.
  useEffect(() => {
    const mine = ++latest.current
    setTasks(null)
    setLoadError(false)
    setNotice('')
    setRowError(null)
    load()
      .then((body) => latest.current === mine && setTasks(body.tasks))
      .catch(() => latest.current === mine && setLoadError(true))
  }, [load, retryKey])

  /** The fresh list, or null when it failed: then the panel shows the error box alone, never the old list next to it. */
  async function refresh(): Promise<StaffTaskItem[] | null> {
    const mine = ++latest.current
    try {
      const body = await load()
      if (latest.current !== mine) return null
      setTasks(body.tasks)
      setLoadError(false)
      return body.tasks
    } catch {
      if (latest.current === mine) setLoadError(true)
      return null
    }
  }

  async function act(task: StaffTaskItem, action: 'start' | 'done') {
    setBusyId(task.id)
    setRowError(null)
    setNotice('')
    try {
      const response = await fetch(`/api/staff-tasks/${task.id}/${action}`, { method: 'POST' })
      if (response.ok) await refresh()
      else if (response.status === 409) {
        const fresh = await refresh()
        // A task that left the list takes its row, and the row's message, with it: say it for the whole panel.
        if (fresh && !fresh.some((t) => t.id === task.id)) setNotice(STALE_MESSAGE)
        else if (fresh) setRowError({ id: task.id, message: STALE_MESSAGE })
      } else setRowError({ id: task.id, message: await errorMessage(response) })
    } catch {
      setRowError({ id: task.id, message: ACTION_FAILED })
    } finally {
      setBusyId(null)
    }
  }

  /** Resolves to null when the task moved, or the message the dialog shows. */
  async function reassign(task: StaffTaskItem, assigneeRef: string): Promise<string | null> {
    try {
      const response = await fetch(`/api/staff-tasks/${task.id}/reassign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assignee_ref: assigneeRef }),
      })
      if (!response.ok) return await errorMessage(response)
      setReassigning(null)
      await refresh()
      return null
    } catch {
      return ACTION_FAILED
    }
  }

  const emptyText = view === 'done' ? 'Chưa có việc nào đã xong' : 'Chưa có việc nào'

  return (
    <section className={kit.pn} aria-labelledby="staff-task-title">
      <div className={kit.ph}>
        <h2 id="staff-task-title">Việc cần làm</h2>
      </div>
      <div className={styles.filters}>
        {isManager && (
          <SegmentedFilter
            label="Phạm vi"
            value={scope}
            onChange={(v) => setScope(v as Scope)}
            options={[{ value: 'mine', label: 'Của tôi' }, { value: 'all', label: 'Cả HTX' }]}
          />
        )}
        <SegmentedFilter
          label="Trạng thái"
          value={view}
          onChange={(v) => setView(v as View)}
          options={[{ value: 'active', label: 'Đang cần làm' }, { value: 'done', label: 'Đã xong' }]}
        />
      </div>

      {loadError && (
        <div className={styles.stateBox}>
          <p role="alert" className={styles.error}>{LOAD_FAILED_MESSAGE}</p>
          <Button variant="secondary" size="sm" onClick={() => setRetryKey((key) => key + 1)}>Thử lại</Button>
        </div>
      )}
      {!loadError && tasks === null && <p role="status" className={styles.empty}>Đang tải việc...</p>}
      {notice && <p role="alert" className={`${styles.error} ${styles.stateBox}`}>{notice}</p>}
      {!loadError && tasks?.length === 0 && <p className={styles.empty}>{emptyText}</p>}
      {!loadError && tasks && tasks.length > 0 && (
        <ul className={styles.rows}>
          {tasks.map((task) => {
            const busy = busyId === task.id
            return (
              <li key={task.id} className={styles.row}>
                <div className={styles.rowMain}>
                  <h3 className={styles.title}>{task.title_vi}</h3>
                  {task.note_vi && <p className={styles.note}>{task.note_vi}</p>}
                  <div className={styles.meta}>
                    <span className={styles.badge}>{sourceLabel(task.source_kind)}</span>
                    <span className={isOverdue(task.due_date, task.status, today) ? styles.overdue : undefined}>
                      Hạn {formatDueDate(task.due_date)}{isOverdue(task.due_date, task.status, today) ? ' (quá hạn)' : ''}
                    </span>
                    {scope === 'all' && <span>Giao cho {task.assignee_name}</span>}
                    {task.conversation_href && <Link href={task.conversation_href} className={styles.link}>Mở hội thoại</Link>}
                  </div>
                </div>
                <div className={styles.rowSide}>
                  <span className={`${styles.pill} ${PILL_CLASS[task.status]}`}>{STATUS_LABEL[task.status]}</span>
                  {task.status === 'open' && task.assignee_ref === `user:${viewerId}` && (
                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => act(task, 'start')}>Bắt đầu</Button>
                  )}
                  {task.status !== 'done' && (
                    <Button size="sm" isLoading={busy} onClick={() => act(task, 'done')}>Xong</Button>
                  )}
                  {isManager && task.status !== 'done' && (
                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => setReassigning(task)}>Giao lại</Button>
                  )}
                </div>
                {rowError?.id === task.id && <p role="alert" className={`${styles.error} ${styles.rowError}`}>{rowError.message}</p>}
              </li>
            )
          })}
        </ul>
      )}
      {reassigning && <ReassignDialog task={reassigning} onClose={() => setReassigning(null)} onSubmit={(ref) => reassign(reassigning, ref)} />}
    </section>
  )
}
