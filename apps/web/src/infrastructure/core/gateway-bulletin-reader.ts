// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { Bulletin, IBulletinRepository } from '@/domain/repositories/IBulletinRepository'
import { CoreGatewayClient, parseCoreTimestamp } from './core-gateway.client'

const BULLETIN_FIELDS = 'id commodity bulletin_vi sources_json model_used is_latest created_at'
// The cooperative's own row ahead of a shared one (nulls last), then the newest.
const OWN_FIRST = '[{ htx_code: desc_nulls_last }, { created_at: desc }]'

interface BulletinRow extends Omit<Bulletin, 'created_at'> {
  created_at: string
}

function toBulletin(row: BulletinRow): Bulletin {
  return { ...row, created_at: parseCoreTimestamp(row.created_at) }
}

// Hasura keeps only published rows of the cooperative in the token or shared ones, so the code only satisfies the port.
export class GatewayBulletinReader implements Pick<IBulletinRepository, 'getLatestBulletin' | 'getAllLatestBulletins'> {
  constructor(private readonly client: CoreGatewayClient) {}

  async getLatestBulletin(commodity: string, _htxCode: string): Promise<Bulletin | null> {
    const data = await this.client.graphql<{ bulletins: BulletinRow[] }>(
      `query ($where: bulletins_bool_exp!) { bulletins(where: $where, order_by: ${OWN_FIRST}, limit: 1) { ${BULLETIN_FIELDS} } }`,
      { where: { commodity: { _eq: commodity }, is_latest: { _eq: true } } }
    )
    return data.bulletins[0] ? toBulletin(data.bulletins[0]) : null
  }

  async getAllLatestBulletins(_htxCode: string): Promise<Bulletin[]> {
    const data = await this.client.graphql<{ bulletins: BulletinRow[] }>(
      `query ($where: bulletins_bool_exp!) { bulletins(where: $where, order_by: ${OWN_FIRST}) { ${BULLETIN_FIELDS} } }`,
      { where: { is_latest: { _eq: true } } }
    )
    // The first row of each commodity is the cooperative's own when it has one.
    const seen = new Set<string>()
    return data.bulletins.filter((row) => !seen.has(row.commodity) && seen.add(row.commodity)).map(toBulletin)
  }

  /** The newest bulletins of any commodity, for the manager and officer lists. */
  async findRecent(limit: number): Promise<Bulletin[]> {
    const data = await this.client.graphql<{ bulletins: BulletinRow[] }>(
      `query ($limit: Int!) { bulletins(order_by: { created_at: desc }, limit: $limit) { ${BULLETIN_FIELDS} } }`,
      { limit }
    )
    return data.bulletins.map(toBulletin)
  }
}
