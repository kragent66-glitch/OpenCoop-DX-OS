// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

'use client'

import React, { useEffect, useState } from 'react'
import { fetchJson } from '@/lib/api/fetch-json'
import type { InputItem } from '@/lib/ledger/types'
import { AdvanceForm } from './AdvanceForm'
import { HouseholdBankSection } from './HouseholdBankSection'
import { ItemCatalogue, type CatalogueStatus } from './ItemCatalogue'
import { TodayAdvances } from './TodayAdvances'
import styles from './ledger.module.css'

/** The accountant's and manager's input desk: items, quick advances, today's list, bank accounts. */
export function InputsPanel({ managerView = false }: { managerView?: boolean }) {
  const [items, setItems] = useState<InputItem[]>([])
  const [catalogueStatus, setCatalogueStatus] = useState<CatalogueStatus>('loading')
  const [catalogueRevision, setCatalogueRevision] = useState(0)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    let active = true
    setCatalogueStatus('loading')
    fetchJson<{ data: InputItem[] }>('/api/input-items')
      .then(body => {
        if (!active) return
        setItems(body.data)
        setCatalogueStatus('ready')
      })
      .catch(() => { if (active) setCatalogueStatus('error') })
    return () => { active = false }
  }, [catalogueRevision])

  const refreshAdvances = () => setRevision(r => r + 1)

  return (
    <>
      <ItemCatalogue managerView={managerView} items={items} status={catalogueStatus} onChanged={() => setCatalogueRevision(r => r + 1)} />
      <div className={styles.columns}>
        <AdvanceForm managerView={managerView} items={items.filter(i => i.active)} onSaved={refreshAdvances} />
        <TodayAdvances managerView={managerView} revision={revision} onVoided={refreshAdvances} />
      </div>
      <HouseholdBankSection managerView={managerView} />
    </>
  )
}
