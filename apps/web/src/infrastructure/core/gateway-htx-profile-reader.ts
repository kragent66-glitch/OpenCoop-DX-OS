// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { HtxProfile } from '@/domain/profile/entities/HtxProfile'
import type { HtxProfileRepository } from '@/domain/profile/ports/HtxProfileRepository'
import type { CoreGatewayClient } from './core-gateway.client'

const PROFILE_FIELDS = 'id name address contact_phone contact_email crop_types season_label htx_code total_area_ha enabled_packs'

interface ProfileRow extends Omit<HtxProfile, 'enabledPacks'> {
  enabled_packs: string[]
}

export class GatewayHtxProfileReader implements Pick<HtxProfileRepository, 'getProfile'> {
  constructor(private readonly client: CoreGatewayClient) {}

  async getProfile(htxCode: string): Promise<HtxProfile | null> {
    const data = await this.client.graphql<{ htx_profiles: ProfileRow[] }>(
      `query ($htxCode: String!) { htx_profiles(where: { htx_code: { _eq: $htxCode } }, limit: 1) { ${PROFILE_FIELDS} } }`,
      { htxCode }
    )
    const row = data.htx_profiles[0]
    if (!row) return null
    const { enabled_packs, ...rest } = row
    return { ...rest, enabledPacks: enabled_packs }
  }
}
