// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

'use client'

import React from 'react'
import type { BackwardTrace, TraceKind, TraceNode } from '@/domain/lineage/backward-trace'
import { ACTIVITY_TYPES } from '@/app/farmer/journal/_components/journal-prefill'
import styles from './recall-drill.module.css'

const KIND_LABELS: Record<TraceKind, string> = { lot: 'Lô', batch: 'Mẻ', ticket: 'Phiếu cân', cycle: 'Lứa', entry: 'Nhật ký' }
/** A journal entry's stored activity code (SPRAYING) shown as its Vietnamese name. */
const activityName = (code: string) => ACTIVITY_TYPES.find(t => t.value === code)?.label ?? code

/** First eight hex digits; the full SHA-256 is the hover text and what a click copies. */
function ProofHash({ hash }: { hash: string }) {
  return (
    <button type="button" className={styles.hash} title={hash} aria-label={`Sao chép mã SHA-256 ${hash}`} onClick={() => navigator.clipboard?.writeText(hash).catch(() => undefined)}>
      {hash.slice(0, 8)}…
    </button>
  )
}

function Level({ nodes }: { nodes: TraceNode[] }) {
  return (
    <ul>
      {nodes.map(n => (
        <li key={`${n.kind}:${n.id}`}>
          <span className={styles.kind}>{KIND_LABELS[n.kind]}</span>
          <span className={styles.node}>{n.kind === 'entry' ? activityName(n.label) : n.kind === 'cycle' ? n.label : n.code}</span>
          {n.kind === 'entry' && <span className={styles.note}> {n.code}</span>}
          {n.kind === 'ticket' && <span className={styles.note}> {n.label}</span>}
          {n.detail && <span className={styles.note}> — {n.detail}</span>}
          {n.shared && <span className={styles.note}> (đã liệt kê ở trên)</span>}
          {n.proof ? <ProofHash hash={n.proof.hash} /> : <span className={styles.note}> chưa có dấu</span>}
          {n.children.length > 0 && <Level nodes={n.children} />}
        </li>
      ))}
    </ul>
  )
}

export function BackwardTree({ trace }: { trace: BackwardTrace & { audit: { with_proof: number; total: number } } }) {
  return (
    <>
      <p className={styles.summary}>
        Truy hồi nguồn gốc lô <strong>{trace.lot_code}</strong> trong {trace.elapsed_ms} ms.{trace.truncated && ' Chuỗi dài nên một phần đã được rút gọn.'}
      </p>
      <p className={styles.auditLine}>Chuỗi kiểm toán: {trace.audit.with_proof}/{trace.audit.total} bản ghi có dấu SHA-256</p>
      <div className={styles.tree}><Level nodes={[trace.root]} /></div>
    </>
  )
}
