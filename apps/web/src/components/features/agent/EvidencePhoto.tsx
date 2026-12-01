// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

'use client'

import React, { useEffect, useState } from 'react'
import styles from './EvidencePhoto.module.css'

type PhotoState = 'loading' | 'ready' | 'pending' | 'quarantined' | 'error'

const STATE_TEXT: Record<Exclude<PhotoState, 'ready'>, string> = {
  loading: 'Đang tải ảnh',
  pending: 'Đang quét ảnh',
  quarantined: 'Ảnh đã bị cách ly',
  error: 'Không tải được ảnh',
}

/**
 * A draft's photo. The endpoint answers 302 to the image once the scanner called it clean. The check runs with
 * `redirect: 'manual'`, so the 302 is read as an opaque redirect and the 409/410 answers keep their status.
 */
export function EvidencePhoto({ proposalId, fileKey }: { proposalId: string; fileKey: string }) {
  const url = `/api/agent/proposals/${proposalId}/evidence-file?key=${encodeURIComponent(fileKey)}`
  const [state, setState] = useState<PhotoState>('loading')

  useEffect(() => {
    let active = true
    setState('loading')
    fetch(url, { redirect: 'manual', credentials: 'same-origin' })
      .then((res) => {
        if (!active) return
        if (res.type === 'opaqueredirect' || res.ok) setState('ready')
        else if (res.status === 409) setState('pending')
        else if (res.status === 410) setState('quarantined')
        else setState('error')
      })
      .catch(() => {
        if (active) setState('error')
      })
    return () => {
      active = false
    }
  }, [url])

  if (state === 'ready') {
    return (
      // A presigned storage link per request: next/image cannot optimise it.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={url}
        alt="Ảnh đính kèm đề xuất"
        loading="lazy"
        className={styles.photo}
        onError={() => setState('error')}
      />
    )
  }
  return (
    <p className={styles.note} role="status">
      {STATE_TEXT[state]}
    </p>
  )
}
