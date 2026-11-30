/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { CoreUnauthorizedError, CoreUnavailableError, ForbiddenError } from '@/domain/errors'
import type { CoreGatewayClient } from '@/infrastructure/core/core-gateway.client'
import { GatewayNotificationReader } from '@/infrastructure/core/gateway-notification-reader'
import { GatewayBulletinReader } from '@/infrastructure/core/gateway-bulletin-reader'
import { GatewayHtxProfileReader } from '@/infrastructure/core/gateway-htx-profile-reader'
import { GatewayMembershipReader } from '@/infrastructure/core/gateway-membership-reader'

jest.mock('@/lib/auth/core-token', () => ({ getCoreToken: jest.fn() }))

// What Hasura sends: JSON, and `timestamp` columns with no zone (they hold UTC).
const zoneless = '2026-07-20T01:02:03.456'
const at = new Date('2026-07-20T01:02:03.456Z')

function fakeCore(data: unknown) {
  const graphql = jest.fn().mockResolvedValue(data)
  return { client: { graphql } as unknown as CoreGatewayClient, graphql }
}
const query = (graphql: jest.Mock) => graphql.mock.calls[0][0] as string
const variables = (graphql: jest.Mock) => graphql.mock.calls[0][1]

const notificationRow = {
  id: 'n1',
  type: 'ANNOUNCEMENT',
  title: 'Họp HTX',
  body: 'Tối nay',
  recipient_id: null,
  household_id: null,
  sender_id: 'm1',
  is_read: false,
  deep_link_url: '/farmer/notifications',
  tts_text: null,
  created_at: zoneless,
}

describe('GatewayNotificationReader', () => {
  test('lists the newest first with the limit, and maps the row to the notification entity', async () => {
    const { client, graphql } = fakeCore({ notifications: [notificationRow] })
    const rows = await new GatewayNotificationReader(client).getRecentByUserId('u1', 'ignored', 5)
    expect(query(graphql)).toContain('notifications(where: $where, order_by: { created_at: desc }, limit: $limit)')
    expect(variables(graphql)).toEqual({ where: {}, limit: 5 })
    expect(rows).toEqual([{ ...notificationRow, created_at: at }])
  })

  test('the unread filter and a type filter narrow the rows the same way Prisma did', async () => {
    const unread = fakeCore({ notifications: [] })
    await new GatewayNotificationReader(unread.client).getRecentByUserId('u1', 'x', 5, 'unread')
    expect(variables(unread.graphql).where).toEqual({ is_read: { _eq: false } })

    const typed = fakeCore({ notifications: [] })
    await new GatewayNotificationReader(typed.client).getRecentByUserId('u1', 'x', 5, 'DISEASE_REPORT')
    expect(variables(typed.graphql).where).toEqual({ type: { _eq: 'DISEASE_REPORT' } })
  })

  test('the unread count is the rows addressed to the user that are unread, not the broadcasts', async () => {
    const { client, graphql } = fakeCore({ notifications_aggregate: { aggregate: { count: 3 } } })
    expect(await new GatewayNotificationReader(client).countUnread('u1')).toBe(3)
    expect(variables(graphql)).toEqual({ where: { recipient_id: { _eq: 'u1' }, is_read: { _eq: false } } })
  })
})

const bulletinRow = {
  id: 'b1',
  commodity: 'Tea',
  bulletin_vi: 'Giá chè',
  sources_json: [{ source: 'x' }],
  model_used: 'm',
  is_latest: true,
  created_at: zoneless,
}
const bulletin = { ...bulletinRow, created_at: at }

describe('GatewayBulletinReader', () => {
  test('the latest of one commodity: own cooperative row before a shared one, then newest', async () => {
    const { client, graphql } = fakeCore({ bulletins: [bulletinRow] })
    expect(await new GatewayBulletinReader(client).getLatestBulletin('Tea', 'TC')).toEqual(bulletin)
    expect(query(graphql)).toContain('order_by: [{ htx_code: desc_nulls_last }, { created_at: desc }], limit: 1')
    expect(variables(graphql)).toEqual({ where: { commodity: { _eq: 'Tea' }, is_latest: { _eq: true } } })
  })

  test('no row is null', async () => {
    const { client } = fakeCore({ bulletins: [] })
    expect(await new GatewayBulletinReader(client).getLatestBulletin('Tea', 'TC')).toBeNull()
  })

  test('one bulletin per commodity: the first row of each, the own cooperative row ahead of a shared one', async () => {
    const own = { ...bulletinRow, id: 'own' }
    const shared = { ...bulletinRow, id: 'shared' }
    const rice = { ...bulletinRow, id: 'rice', commodity: 'Rice' }
    const { client, graphql } = fakeCore({ bulletins: [own, shared, rice] })
    const rows = await new GatewayBulletinReader(client).getAllLatestBulletins('TC')
    expect(rows.map((r) => r.id)).toEqual(['own', 'rice'])
    expect(variables(graphql)).toEqual({ where: { is_latest: { _eq: true } } })
    expect(query(graphql)).toContain('order_by: [{ htx_code: desc_nulls_last }, { created_at: desc }]')
  })

  test('the recent list is newest first, with the page size', async () => {
    const { client, graphql } = fakeCore({ bulletins: [bulletinRow] })
    expect(await new GatewayBulletinReader(client).findRecent(10)).toEqual([bulletin])
    expect(query(graphql)).toContain('bulletins(order_by: { created_at: desc }, limit: $limit)')
    expect(variables(graphql)).toEqual({ limit: 10 })
  })
})

describe('GatewayHtxProfileReader', () => {
  const row = {
    id: 'htx-tc',
    name: 'HTX Tân Cương',
    address: 'Thái Nguyên',
    contact_phone: '0280',
    contact_email: null,
    crop_types: ['Chè'],
    season_label: 'Lứa 1',
    htx_code: 'TC',
    total_area_ha: 12.5,
    enabled_packs: ['tea'],
  }

  test('reads the profile of the code and maps it to the entity', async () => {
    const { client, graphql } = fakeCore({ htx_profiles: [row] })
    expect(await new GatewayHtxProfileReader(client).getProfile('TC')).toEqual({
      id: 'htx-tc',
      name: 'HTX Tân Cương',
      address: 'Thái Nguyên',
      contact_phone: '0280',
      contact_email: null,
      crop_types: ['Chè'],
      season_label: 'Lứa 1',
      htx_code: 'TC',
      total_area_ha: 12.5,
      enabledPacks: ['tea'],
    })
    expect(variables(graphql)).toEqual({ htxCode: 'TC' })
    expect(query(graphql)).toContain('htx_profiles(where: { htx_code: { _eq: $htxCode } }, limit: 1)')
  })

  test('a cooperative the role cannot read is null', async () => {
    const { client } = fakeCore({ htx_profiles: [] })
    expect(await new GatewayHtxProfileReader(client).getProfile('XX')).toBeNull()
  })
})

describe('GatewayMembershipReader', () => {
  test('lists the rows the role may read, newest first', async () => {
    const row = { id: 'm1', keycloak_user_id: 'u1', htx_profile_id: 'htx-tc', roles: ['farmer'], created_at: zoneless }
    const { client, graphql } = fakeCore({ htx_memberships: [row] })
    expect(await new GatewayMembershipReader(client).list()).toEqual([{ ...row, created_at: at }])
    expect(query(graphql)).toContain('htx_memberships(order_by: { created_at: desc })')
  })
})

describe.each([
  ['unauthorized', new CoreUnauthorizedError()],
  ['forbidden', new ForbiddenError('no')],
  ['unavailable', new CoreUnavailableError()],
])('a %s gateway answer', (_name, error) => {
  const failing = () => ({ graphql: jest.fn().mockRejectedValue(error) }) as unknown as CoreGatewayClient

  test.each([
    ['notifications', () => new GatewayNotificationReader(failing()).getRecentByUserId('u', 'h', 5)],
    ['unread count', () => new GatewayNotificationReader(failing()).countUnread('u')],
    ['latest bulletin', () => new GatewayBulletinReader(failing()).getLatestBulletin('Tea', 'TC')],
    ['all bulletins', () => new GatewayBulletinReader(failing()).getAllLatestBulletins('TC')],
    ['recent bulletins', () => new GatewayBulletinReader(failing()).findRecent(10)],
    ['profile', () => new GatewayHtxProfileReader(failing()).getProfile('TC')],
    ['memberships', () => new GatewayMembershipReader(failing()).list()],
  ])('reaches the caller unchanged from %s, with no fallback', async (_read, read) => {
    await expect(read()).rejects.toBe(error)
  })
})
