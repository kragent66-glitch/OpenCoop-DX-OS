// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React, { useState } from 'react'
import { Button } from '@/components/ui'
import styles from './BatchBar.module.css'

export interface BatchRow {
  id: string
  title: string
  message: string
  /** The server did not process it in time (`not_processed`): it can be sent again. */
  retry: boolean
}

interface BatchBarProps {
  selectedCount: number
  busy: boolean
  error: string | null
  rows: BatchRow[]
  onApprove: () => void
  onReject: (note: string) => void
  onRetry: () => void
  onClear: () => void
}

/** The batch controls: one note for a batch rejection, the two batch decisions, and what the last batch did. */
export function BatchBar({ selectedCount, busy, error, rows, onApprove, onReject, onRetry, onClear }: BatchBarProps) {
  const [note, setNote] = useState('')
  const [noteError, setNoteError] = useState<string | null>(null)

  const retryCount = rows.filter((row) => row.retry).length
  if (selectedCount === 0 && rows.length === 0 && !error) return null

  const reject = () => {
    const trimmed = note.trim()
    if (!trimmed) {
      setNoteError('Vui lòng nhập lý do từ chối')
      return
    }
    setNoteError(null)
    onReject(trimmed)
  }

  return (
    <section className={styles.bar} aria-label="Duyệt theo lô">
      {selectedCount > 0 ? (
        <>
          <div className={styles.summary}>
            <p className={styles.count}>Đã chọn {selectedCount} đề xuất</p>
            <button type="button" className={styles.clear} onClick={onClear}>
              Bỏ chọn
            </button>
          </div>
          <div className={styles.field}>
            <label htmlFor="batch-reject-note" className={styles.label}>
              Lý do chung khi từ chối
            </label>
            <textarea
              id="batch-reject-note"
              className={styles.textarea}
              rows={2}
              maxLength={500}
              value={note}
              aria-invalid={noteError ? true : undefined}
              aria-describedby={noteError ? 'batch-reject-note-error' : undefined}
              onChange={(e) => setNote(e.target.value)}
            />
            {noteError && (
              <p id="batch-reject-note-error" role="alert" className={styles.error}>
                {noteError}
              </p>
            )}
          </div>
          <div className={styles.actions}>
            <Button variant="primary" isLoading={busy} disabled={busy} onClick={onApprove}>
              Duyệt {selectedCount} đề xuất
            </Button>
            <Button variant="danger" disabled={busy} onClick={reject}>
              Từ chối {selectedCount} đề xuất
            </Button>
          </div>
        </>
      ) : (
        <p className={styles.count}>Chọn các đề xuất cùng loại để duyệt theo lô (tối đa 50).</p>
      )}

      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}

      {rows.length > 0 && (
        <ul className={styles.results} aria-label="Kết quả lô gần nhất">
          {rows.map((row) => (
            <li key={row.id} className={styles.result}>
              <span className={styles.resultTitle}>{row.title}</span>
              <span className={styles.resultMessage}>{row.message}</span>
            </li>
          ))}
        </ul>
      )}

      {retryCount > 0 && (
        <div className={styles.retry}>
          <p className={styles.meta}>{retryCount} đề xuất chưa được xử lý do hết thời gian chờ.</p>
          <Button variant="secondary" disabled={busy} onClick={onRetry}>
            Gửi lại
          </Button>
        </div>
      )}
    </section>
  )
}
