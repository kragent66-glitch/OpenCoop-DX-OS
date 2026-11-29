// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { render, screen } from '@testing-library/react'
import { BackwardTree } from '@/components/features/lineage/BackwardTree'

const node = (kind: string, id: string, code: string, label: string, children: unknown[] = []) => ({ kind, id, code, label, proof: null, children, shared: false })

test('journal entries show the Vietnamese activity name, not the stored code', () => {
  const trace = {
    lot_code: 'TC-L1', elapsed_ms: 3, truncated: false, audit: { with_proof: 0, total: 3 },
    root: node('lot', 'l1', 'TC-L1', 'Lô', [node('cycle', 'c1', 'TC-A1', 'Thửa TC-A1', [node('entry', 'e1', '2026-11-01', 'SPRAYING'), node('entry', 'e2', '2026-11-02', 'FERTILIZING')])]),
  }
  render(<BackwardTree trace={trace as never} />)
  expect(screen.getByText('Phun thuốc')).toBeInTheDocument()
  expect(screen.getByText('Bón phân')).toBeInTheDocument()
  expect(screen.queryByText('SPRAYING')).not.toBeInTheDocument()
})
