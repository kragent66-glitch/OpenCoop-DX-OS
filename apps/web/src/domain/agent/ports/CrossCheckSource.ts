// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { CrossCheckData } from '../cross-check-simulation'

/** The cooperative's own records of the last 30 days that the cross-check rules read; one HTX only. */
export interface CrossCheckSource {
  load(htxProfileId: string, now: Date): Promise<CrossCheckData>
}
