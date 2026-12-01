// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

'use client'

import Link from 'next/link'
import React, { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button, Card, Skeleton } from '@/components/ui'
import { fetchJson, LOAD_FAILED_MESSAGE } from '@/lib/api/fetch-json'
import { CAMPAIGN_CHANGED_EVENT } from './CampaignPanel'
import type { ProposalInboxItem } from './ProposalInbox'
import styles from './AutoLane.module.css'

interface AutoRun {
  proposal_id: string
  kind: string
  title_vi: string
  preview: string
  ran_at: string
  status: string
}

interface AutopilotToday {
  ran: number
  blocked: number
  pending: number
  items: AutoRun[]
}

const BLOCK_MESSAGE: Record<string, string> = {
  blocked: 'Đã chặn. Việc sẽ chờ người duyệt.',
  already_ran: 'Việc đã chạy, không chặn được nữa.',
  not_scheduled: 'Việc không còn lịch chạy.',
  not_found: 'Không tìm thấy đề xuất.',
}

const TIME_FORMAT = new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Ho_Chi_Minh' })

function formatTime(raw: string | null | undefined): string {
  if (!raw) return '—'
  const date = new Date(raw)
  return Number.isNaN(date.getTime()) ? '—' : TIME_FORMAT.format(date)
}

/**
 * The auto lane: what the autopilot runs on its own today, and what is scheduled to run (with Chặn).
 * A manager can open a run in the approval lane; an officer sees the same run as plain text.
 */
export function AutoLane({ role }: { role: 'manager' | 'officer' }) {
  const [enabled, setEnabled] = useState(false)
  const [today, setToday] = useState<AutopilotToday | null>(null)
  const [scheduled, setScheduled] = useState<ProposalInboxItem[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const [auto, open] = await Promise.all([
        fetchJson<{ data: { enabled: boolean; today: AutopilotToday } }>('/api/agent/autopilot'),
        fetchJson<{ data?: ProposalInboxItem[] }>('/api/agent/proposals?view=open'),
      ])
      setEnabled(auto.data.enabled)
      setToday(auto.data.today)
      setScheduled((open.data ?? []).filter((item) => item.runAt).sort((a, b) => String(a.runAt).localeCompare(String(b.runAt))))
      setFailed(false)
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
    // The approval lane and this lane share decisions: either side announces a change and both reload.
    window.addEventListener(CAMPAIGN_CHANGED_EVENT, load)
    return () => window.removeEventListener(CAMPAIGN_CHANGED_EVENT, load)
  }, [load])

  const block = async (item: ProposalInboxItem) => {
    setBusyId(item.id)
    try {
      const res = await fetch(`/api/agent/proposals/${item.id}/block`, { method: 'POST' })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) toast.error(json?.error?.message || 'Không thể chặn việc này')
      else toast.success(BLOCK_MESSAGE[json?.data?.outcome] ?? 'Đã xử lý yêu cầu chặn.')
      window.dispatchEvent(new Event(CAMPAIGN_CHANGED_EVENT))
    } catch {
      toast.error('Lỗi kết nối khi chặn việc')
    } finally {
      setBusyId(null)
    }
  }

  const ranCount = today?.items.length ?? 0
  const hasNothing = !loading && !failed && scheduled.length === 0 && ranCount === 0

  return (
    <section className={styles.lane} aria-labelledby="auto-lane-title">
      <div className={styles.head}>
        <h2 id="auto-lane-title" className={styles.title}>Tự chạy</h2>
        {today && (
          <p className={styles.summary}>
            {enabled ? 'Đang bật' : 'Đang tắt'} · hôm nay đã chạy {today.ran}, bị chặn {today.blocked}, chờ {today.pending}
          </p>
        )}
      </div>

      {loading ? (
        <div className={styles.list} aria-busy="true" aria-label="Đang tải việc tự chạy">
          <Skeleton variant="text" width="60%" height={16} />
          <Skeleton variant="rect" width="100%" height={56} />
        </div>
      ) : failed ? (
        <Card className={styles.stateCard}>
          <p className={styles.errorText}>{LOAD_FAILED_MESSAGE}</p>
          <Button variant="secondary" onClick={load}>
            Thử lại
          </Button>
        </Card>
      ) : (
        <div className={styles.list}>
          {scheduled.map((item) => (
            <Card key={item.id} className={styles.row}>
              <div className={styles.rowHead}>
                <p className={styles.rowTitle}>{item.titleVi}</p>
                <span className={styles.meta}>Chạy lúc {formatTime(item.runAt)}</span>
              </div>
              {item.preview.length > 0 && <p className={styles.preview}>{item.preview.join(' ')}</p>}
              {item.canDecide && (
                <Button variant="secondary" isLoading={busyId === item.id} disabled={busyId !== null} onClick={() => block(item)}>
                  Chặn
                </Button>
              )}
            </Card>
          ))}

          {today?.items.map((run) => (
            <Card key={run.proposal_id} className={styles.row}>
              <div className={styles.rowHead}>
                <p className={styles.rowTitle}>{run.title_vi}</p>
                <span className={styles.meta}>
                  {run.status === 'failed' ? 'Lỗi' : 'Đã chạy'} lúc {formatTime(run.ran_at)}
                </span>
              </div>
              <p className={styles.preview}>{run.preview}</p>
              {role === 'manager' && (
                <Link href={`/manager/ai?proposal=${run.proposal_id}`} className={styles.inlineLink}>
                  Mở đề xuất
                </Link>
              )}
            </Card>
          ))}

          {hasNothing && <p className={styles.empty}>Chưa có việc tự chạy hôm nay</p>}
        </div>
      )}
    </section>
  )
}
