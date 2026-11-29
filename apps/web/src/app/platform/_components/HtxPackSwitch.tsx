// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { PACK_IDS, type PackId } from '@/domain/packs/packs'
import styles from './platform.module.css'

const PACK_LABELS: Record<PackId, string> = { 'tea-core': 'Gói chè (tea-core)' }

/** One checkbox per catalogue pack for a cooperative; each change is saved at once. */
export function HtxPackSwitch({ htxCode, initialPacks }: { htxCode: string; initialPacks: string[] }) {
  const [packs, setPacks] = useState(initialPacks)
  const [busy, setBusy] = useState(false)

  const toggle = async (pack: PackId) => {
    if (busy) return
    const next = packs.includes(pack) ? packs.filter((p) => p !== pack) : [...packs, pack]
    setBusy(true)
    try {
      const res = await fetch(`/api/platform/htx/${htxCode}/packs`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packs: next }),
      })
      if (!res.ok) throw new Error()
      setPacks(next)
      toast.success(`Đã lưu gói ngành của ${htxCode}`)
    } catch {
      toast.error('Không lưu được gói ngành. Thử lại sau.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.packs}>
      {PACK_IDS.map((pack) => (
        <label key={pack} className={styles.pack}>
          <input type="checkbox" checked={packs.includes(pack)} aria-disabled={busy} onChange={() => toggle(pack)} />
          {PACK_LABELS[pack]}
        </label>
      ))}
    </div>
  )
}
