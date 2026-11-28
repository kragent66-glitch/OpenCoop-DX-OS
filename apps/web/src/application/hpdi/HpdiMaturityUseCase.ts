// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers
import { computeHpdiMaturity, type HpdiMaturityView } from '@/domain/hpdi/hpdi-maturity'
import type { HpdiSource } from '@/domain/hpdi/ports/HpdiSource'

export class HpdiMaturityUseCase {
  constructor(private readonly source: HpdiSource) {}

  async read(htxProfileId: string, htxCode: string, now: Date): Promise<HpdiMaturityView> {
    return computeHpdiMaturity(await this.source.load(htxProfileId, htxCode, now))
  }
}
