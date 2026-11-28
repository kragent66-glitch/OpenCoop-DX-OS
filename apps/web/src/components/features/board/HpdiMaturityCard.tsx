// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import type { HpdiMaturityView } from '@/domain/hpdi/hpdi-maturity'
import { BoardBlock } from './BoardBlock'
import styles from './board.module.css'

interface Props {
  /** Null when the figures failed to load. */
  hpdi: HpdiMaturityView | null
}

/** Below the six blocks: a self-assessment of the four H-P-D-I spaces, with what each figure is computed from. */
export function HpdiMaturityCard({ hpdi }: Props) {
  return (
    <div className={styles.wide}>
      <BoardBlock title="Mức trưởng thành H-P-D-I" failedText={hpdi ? undefined : 'Chưa tải được chỉ số trưởng thành.'}>
        {hpdi && (
          <>
            <p className={styles.muted}>Chỉ số tự đánh giá, tính từ dữ liệu của HTX</p>
            {!hpdi.ready ? (
              <p role="status" className={styles.line}>{hpdi.nextStepVi}</p>
            ) : (
              <>
                <p className={styles.bigValue}>{hpdi.overall === null ? 'Chưa đủ dữ liệu để tính' : <>{hpdi.overall}<span className={styles.unit}> / 100</span></>}</p>
                <ul className={styles.list}>
                  {hpdi.spaces.map(space => (
                    <li key={space.space} className={styles.hpdiSpace}>
                      <div className={styles.row}>
                        <span>{space.space} · {space.nameVi}</span>
                        <strong>{space.score === null ? 'Chưa đủ dữ liệu để tính' : `${space.score} / 100`}</strong>
                      </div>
                      <ul className={styles.hpdiMetrics}>
                        {space.metrics.map(m => (
                          <li key={m.labelVi} className={styles.muted}>
                            {m.labelVi}: {m.value === null ? 'chưa tính được' : `${m.value}%`} ({m.basisVi})
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
                {hpdi.nextStepVi && <p className={styles.muted}>{hpdi.nextStepVi}</p>}
              </>
            )}
          </>
        )}
      </BoardBlock>
    </div>
  )
}
