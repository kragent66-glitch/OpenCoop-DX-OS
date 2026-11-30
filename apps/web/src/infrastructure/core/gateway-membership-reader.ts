// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { CoreGatewayClient, parseCoreTimestamp } from './core-gateway.client'

export interface MembershipRow {
  id: string
  keycloak_user_id: string
  htx_profile_id: string
  roles: string[]
  created_at: Date
}

export class GatewayMembershipReader {
  constructor(private readonly client: CoreGatewayClient) {}

  /** The role decides the rows: a manager or officer gets the cooperative, a farmer only its own row. */
  async list(): Promise<MembershipRow[]> {
    const data = await this.client.graphql<{ htx_memberships: (Omit<MembershipRow, 'created_at'> & { created_at: string })[] }>(
      'query { htx_memberships(order_by: { created_at: desc }) { id keycloak_user_id htx_profile_id roles created_at } }'
    )
    return data.htx_memberships.map((row) => ({ ...row, created_at: parseCoreTimestamp(row.created_at) }))
  }
}
