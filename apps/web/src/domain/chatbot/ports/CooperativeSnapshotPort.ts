// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

export interface CooperativeSnapshot {
  htxCode: string
  htxName: string
  asOfVi: string
  summaryTextVi: string
  sources: string[]
}

export interface CooperativeSnapshotPort {
  loadSnapshot(htxCode: string, now: Date): Promise<CooperativeSnapshot | null>
}
