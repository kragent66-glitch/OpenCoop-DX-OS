// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

'use client'

import React, { useCallback, useEffect, useRef, useState } from 'react'
import { GitBranch } from 'lucide-react'
import kit from '@/components/features/dashboard/page-kit.module.css'
import type { LineageEdge, LineageNode, RecallDrillReport } from '@/domain/lineage/lineage-graph'
import type { BackwardTrace } from '@/domain/lineage/backward-trace'
import { BackwardTree } from './BackwardTree'
import styles from './recall-drill.module.css'

const OPEN_EVENT = 'dxos:recall-trace'
type BackwardView = BackwardTrace & { audit: { with_proof: number; total: number } }

/** One click from a lot row: opens the panel below with that lot's backward trace. */
export function RecallTraceButton({ lotCode }: { lotCode: string }) {
  return (
    <button type="button" className={styles.traceBtn} aria-label={`Truy hồi lô ${lotCode}`} onClick={e => { e.stopPropagation(); window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: lotCode })) }}>
      Truy hồi
    </button>
  )
}

const ROOT_LABELS = { lot: 'Lô hàng', parcel: 'Thửa', batch: 'Mẻ sao', pesticide: 'Thuốc BVTV' } as const
const KIND_LABELS: Record<LineageNode['kind'], string> = { lot: 'Lô', parcel: 'Thửa', batch: 'Mẻ', pesticide: 'Thuốc', order: 'Đơn hàng' }
const PLACEHOLDERS = { lot: 'Mã lô, ví dụ TC-CHE-20261128-001', parcel: 'Mã thửa, ví dụ TC-A1', batch: 'Mã mẻ, ví dụ TC-MS-20261128-01', pesticide: 'Tên thuốc, ví dụ Regent 800WG' } as const

type RootKind = keyof typeof ROOT_LABELS

function messageOf(body: unknown, fallback: string): string {
  const message = (body as { error?: { message?: string } } | null)?.error?.message
  return message ?? fallback
}

function TreeLevel({ ids, report, onDownload, path }: { ids: string[]; report: RecallDrillReport; onDownload: (lot: string) => void; path: string[] }) {
  const byId = new Map(report.nodes.map(n => [n.id, n]))
  const orders = new Map<string, string[]>()
  for (const o of report.blast_radius.affected_orders) orders.set(o.order_no, [...(orders.get(o.order_no) ?? []), `${o.recipient_label}, ${(o.delivered_g / 1000).toLocaleString('vi-VN')} kg`])
  return (
    <ul>
      {ids.map(id => {
        const node = byId.get(id)
        if (!node) return null
        const children = report.edges.filter(e => e.from === id && !path.includes(e.to)).map(e => e.to)
        return (
          <li key={id}>
            <span className={styles.kind}>{KIND_LABELS[node.kind]}</span>
            <span className={styles.node}>{node.code}</span>
            {node.kind === 'order' && orders.get(node.code) && <span className={styles.note}> — {orders.get(node.code)!.join('; ')}</span>}
            {node.kind === 'lot' && <button type="button" className={styles.link} onClick={() => onDownload(node.code)}>Tải bằng chứng</button>}
            {children.length > 0 && <TreeLevel ids={children} report={report} onDownload={onDownload} path={[...path, id]} />}
          </li>
        )
      })}
    </ul>
  )
}

/** Roots of the drawn tree: the nodes nothing points to. */
function topNodes(nodes: LineageNode[], edges: LineageEdge[]): string[] {
  const targeted = new Set(edges.map(e => e.to))
  const tops = nodes.filter(n => !targeted.has(n.id)).map(n => n.id)
  return tops.length ? tops : nodes.slice(0, 1).map(n => n.id)
}

export function RecallDrillPanel() {
  const [kind, setKind] = useState<RootKind>('lot')
  const [code, setCode] = useState('')
  const [report, setReport] = useState<RecallDrillReport | null>(null)
  const [backward, setBackward] = useState<BackwardView | null>(null)
  const [open, setOpen] = useState(false)
  const panelRef = useRef<HTMLDetailsElement>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const trace = useCallback(async (rootKind: RootKind, rootCode: string, direction: 'forward' | 'backward') => {
    setLoading(true)
    setError(null)
    setReport(null)
    setBackward(null)
    try {
      const params: Record<string, string> = direction === 'backward' ? { kind: rootKind, code: rootCode, direction } : { kind: rootKind, code: rootCode }
      const res = await fetch(`/api/lineage?${new URLSearchParams(params)}`)
      const body = await res.json().catch(() => null)
      if (!res.ok) throw new Error(messageOf(body, 'Không thể truy vết lúc này. Vui lòng thử lại sau.'))
      if (direction === 'backward') setBackward(body.data)
      else setReport(body.data)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể truy vết lúc này. Vui lòng thử lại sau.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const onOpen = (e: Event) => {
      const lotCode = String((e as CustomEvent).detail ?? '').trim()
      if (!lotCode) return
      setOpen(true)
      panelRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
      setKind('lot')
      setCode(lotCode)
      void trace('lot', lotCode, 'backward')
    }
    window.addEventListener(OPEN_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_EVENT, onOpen)
  }, [trace])

  const run = (event: React.FormEvent) => {
    event.preventDefault()
    if (code.trim()) void trace(kind, code.trim(), 'forward')
  }

  const download = async (lotCode: string) => {
    setError(null)
    try {
      const res = await fetch(`/api/lineage/bundle?lot=${encodeURIComponent(lotCode)}`)
      if (!res.ok) throw new Error(messageOf(await res.json().catch(() => null), 'Không tải được bằng chứng.'))
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement('a')
      a.href = url
      a.download = `evidence-${lotCode}.json`
      a.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không tải được bằng chứng.')
    }
  }

  const radius = report?.blast_radius
  return (
    <details ref={panelRef} className={`${kit.card} ${styles.panel}`} open={open} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary><GitBranch size={18} aria-hidden="true" /> Truy vết và thu hồi thử</summary>
      <div className={styles.body}>
        <p className={styles.hint}>Chạy thử xem một thửa, thuốc, mẻ hoặc lô ảnh hưởng đến đâu. Chỉ xem, không thay đổi dữ liệu nào.</p>
        <form className={styles.form} onSubmit={run}>
          <select aria-label="Loại mã" value={kind} onChange={e => setKind(e.target.value as RootKind)}>
            {(Object.keys(ROOT_LABELS) as RootKind[]).map(k => <option key={k} value={k}>{ROOT_LABELS[k]}</option>)}
          </select>
          <input aria-label="Mã cần truy vết" placeholder={PLACEHOLDERS[kind]} value={code} onChange={e => setCode(e.target.value)} />
          <button type="submit" className={kit.primary} disabled={loading || !code.trim()}>{loading ? 'Đang truy vết...' : 'Chạy thử thu hồi'}</button>
          {kind === 'lot' && <button type="button" className={styles.traceBtn} disabled={loading || !code.trim()} onClick={() => void trace('lot', code.trim(), 'backward')}>Truy hồi nguồn gốc</button>}
        </form>
        {error && <p className={styles.error} role="alert">{error}</p>}
        {backward && <BackwardTree trace={backward} />}
        {report && radius && (
          <>
            <p className={styles.summary}>
              Nếu thu hồi <strong>{report.root.code}</strong>: ảnh hưởng <strong>{radius.parcel_codes.length}</strong> thửa, <strong>{radius.ticket_count}</strong> phiếu cân,{' '}
              <strong>{radius.batch_codes.length}</strong> mẻ, <strong>{radius.lot_codes.length}</strong> lô; đã giao theo <strong>{radius.affected_orders.length}</strong> đơn hàng;
              còn tồn <strong>{(radius.remaining_stock_g / 1000).toLocaleString('vi-VN')} kg</strong>. Tính trong {report.elapsed_ms} ms.
            </p>
            {report.nodes.length <= 1 ? <div className={kit.state}>Mã này chưa liên quan đến lô hay đơn hàng nào.</div> : (
              <div className={styles.tree}><TreeLevel ids={topNodes(report.nodes, report.edges)} report={report} onDownload={download} path={[]} /></div>
            )}
          </>
        )}
      </div>
    </details>
  )
}
