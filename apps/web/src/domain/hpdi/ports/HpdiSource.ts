// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers
import type { HpdiRawMetrics } from '../hpdi-maturity'

/** Counts of one cooperative's own records; every method is one HTX only. */
export interface HpdiSource {
  load(htxProfileId: string, htxCode: string, now: Date): Promise<HpdiRawMetrics>
}
