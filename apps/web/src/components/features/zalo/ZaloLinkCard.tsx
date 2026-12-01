// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

'use client'

import React, { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui'
import { fetchJson, LOAD_FAILED_MESSAGE } from '@/lib/api/fetch-json'
import styles from '../telegram/TelegramLinkCard.module.css'

interface ZaloStatus {
  linked: boolean
  linked_at: string | null
  available: boolean
}

async function call<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new Error(body?.error?.message ?? LOAD_FAILED_MESSAGE)
  return body.data as T
}

/** "Kết nối Zalo" on the profile page: a one-time code the member sends to the cooperative's Official Account. */
export function ZaloLinkCard() {
  const [status, setStatus] = useState<ZaloStatus | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [code, setCode] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    setLoadFailed(false)
    fetchJson<{ data: ZaloStatus }>('/api/zalo/link/status').then((res) => setStatus(res.data)).catch(() => setLoadFailed(true))
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (err) {
      setError(err instanceof Error ? err.message : LOAD_FAILED_MESSAGE)
    } finally {
      setBusy(false)
    }
  }

  const connect = () => run(async () => {
    setCopied(false)
    setCode((await call<{ code: string }>('/api/zalo/link', { method: 'POST' })).code)
  })
  const disconnect = () => run(async () => {
    await call('/api/zalo/link', { method: 'DELETE' })
    setCode(null)
    load()
  })
  const copy = () => run(async () => {
    await navigator.clipboard.writeText(code ?? '')
    setCopied(true)
  })

  const heading = <h2 className={styles.title}>Kết nối Zalo</h2>
  if (loadFailed) {
    return <section aria-label="Kết nối Zalo" className={styles.card}>{heading}<p className={styles.description}>{LOAD_FAILED_MESSAGE}</p></section>
  }
  // Nothing to offer while the platform cannot receive Zalo messages: hide the card instead of showing a dead button.
  if (!status || !status.available) return null
  return (
    <section aria-label="Kết nối Zalo" className={styles.card}>
      {heading}
      <p className={styles.description}>
        {status.linked ? 'Đã kết nối. Bạn có thể nhắn cho Zalo OA của nền tảng.' : 'Lấy mã, rồi gửi mã đó cho Zalo OA của nền tảng để kết nối tài khoản.'}
      </p>
      <div className={styles.actions}>
        {status.linked ? (
          <Button variant="secondary" onClick={disconnect} disabled={busy}>Gỡ liên kết</Button>
        ) : (
          <Button variant="primary" onClick={connect} disabled={busy}>Lấy mã kết nối</Button>
        )}
      </div>
      {code && !status.linked && (
        <p className={styles.hint}>
          Gửi mã này cho Zalo OA của nền tảng (dùng một lần, hết hạn sau 10 phút): <code className={styles.code}>{code}</code>{' '}
          <Button variant="secondary" onClick={copy} disabled={busy}>{copied ? 'Đã sao chép' : 'Sao chép'}</Button>
        </p>
      )}
      {error && <p role="alert" className={styles.error}>{error}</p>}
    </section>
  )
}
