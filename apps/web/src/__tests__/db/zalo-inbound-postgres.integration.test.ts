/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Runs against a throwaway Postgres built by scripts/db-integration.sh, and only when ZALO_TEST_DATABASE_URL is set.

export {}

const zaloDatabaseUrl = process.env.ZALO_TEST_DATABASE_URL
const maybeZalo = zaloDatabaseUrl ? describe : describe.skip

maybeZalo('Zalo inbound on a real Postgres', () => {
  let prisma: import('@prisma/client').PrismaClient
  let repo: import('@/infrastructure/db/zalo/PrismaZaloInboundRepository').PrismaZaloInboundRepository
  let creds: import('@/infrastructure/db/zalo/PrismaZaloRepository').PrismaZaloRepository
  const run = String(Date.now())
  const NOW = new Date('2026-12-01T03:00:00Z')
  const user = `z-${run}`

  beforeAll(() => {
    process.env.DATABASE_URL = zaloDatabaseUrl
    ;({ prisma } = require('@/infrastructure/db/prisma.client'))
    repo = new (require('@/infrastructure/db/zalo/PrismaZaloInboundRepository').PrismaZaloInboundRepository)()
    creds = new (require('@/infrastructure/db/zalo/PrismaZaloRepository').PrismaZaloRepository)()
  })

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM platform.zalo_inbound WHERE zalo_user_id = ${user}`
    await prisma.$executeRaw`DELETE FROM platform.zalo_link_codes WHERE user_id LIKE ${`kc-${run}%`}`
    await prisma.$disconnect()
  })

  it('records a msg_id once and deletes rows older than 7 days on every insert', async () => {
    await prisma.$executeRaw`INSERT INTO platform.zalo_inbound (msg_id, zalo_user_id, kind, received_at) VALUES (${`old-${run}`}, ${user}, 'text', ${new Date(NOW.getTime() - 8 * 86_400_000)})`
    await prisma.$executeRaw`INSERT INTO platform.zalo_inbound (msg_id, zalo_user_id, kind, received_at) VALUES (${`six-${run}`}, ${user}, 'text', ${new Date(NOW.getTime() - 6 * 86_400_000)})`
    expect(await repo.recordInbound({ msgId: `m1-${run}`, zaloUserId: user, kind: 'text', imageUrl: null }, NOW)).toBe(true)
    expect(await repo.recordInbound({ msgId: `m1-${run}`, zaloUserId: user, kind: 'text', imageUrl: null }, NOW)).toBe(false)
    const left = await prisma.$queryRaw<{ msg_id: string }[]>`SELECT msg_id FROM platform.zalo_inbound WHERE zalo_user_id = ${user} ORDER BY msg_id`
    expect(left.map((r) => r.msg_id)).toEqual([`m1-${run}`, `six-${run}`])
  })

  it('consumes a code once, refuses an expired one, and keeps one active link per Zalo user and per member', async () => {
    const mk = (hash: string, userId: string, expiresAt: Date) => repo.createLinkCode({ codeHash: `${hash}-${run}`, userId, userName: 'Lê Thị Hoa', role: 'farmer', htxCode: 'ST', expiresAt })
    await mk('a', `kc-${run}-1`, new Date(NOW.getTime() + 600_000))
    await mk('b', `kc-${run}-1`, new Date(NOW.getTime() - 1000))
    expect((await repo.consumeLinkCode(`a-${run}`, NOW))?.userId).toBe(`kc-${run}-1`)
    expect(await repo.consumeLinkCode(`a-${run}`, NOW)).toBeNull()
    expect(await repo.consumeLinkCode(`b-${run}`, NOW)).toBeNull()
    await repo.replaceLink({ zaloUserId: user, userId: `kc-${run}-1`, userName: 'Lê Thị Hoa', role: 'farmer', htxCode: 'ST' }, NOW)
    await repo.replaceLink({ zaloUserId: user, userId: `kc-${run}-2`, userName: null, role: 'officer', htxCode: 'ST' }, NOW)
    expect((await repo.activeLinkByZaloUser(user))?.userId).toBe(`kc-${run}-2`)
    expect(await repo.activeLinkByUser(`kc-${run}-1`)).toBeNull()
    expect(await repo.unlinkUser(`kc-${run}-2`, NOW)).toBe(1)
    await prisma.$executeRaw`DELETE FROM platform.zalo_links WHERE zalo_user_id = ${user}`
  })

  it('leases pending images once, takes them back after the lease, and finishes only a leased row', async () => {
    const id = `img-${run}`
    await repo.recordInbound({ msgId: id, zaloUserId: user, kind: 'image', imageUrl: 'https://cdn.example/a.jpg' }, NOW)
    expect((await repo.leasePendingMedia(5, 60, NOW)).filter((m) => m.msgId === id)).toHaveLength(1)
    expect((await repo.leasePendingMedia(5, 60, NOW)).filter((m) => m.msgId === id)).toHaveLength(0)
    expect((await repo.leasePendingMedia(5, 60, new Date(NOW.getTime() + 61_000))).filter((m) => m.msgId === id)).toHaveLength(1)
    expect(await repo.finishMedia(id, 'done')).toEqual({ zaloUserId: user })
    expect(await repo.finishMedia(id, 'done')).toBeNull()
  })

  it('lets an assistant request come from either channel and refuses a mixed or empty identity', async () => {
    const insert = (channel: string, tg: number | null, chat: number | null, zalo: string | null) => prisma.$executeRaw`
      INSERT INTO platform.assistant_requests (htx_code, channel, telegram_user_id, chat_id, zalo_user_id, user_id, role, text)
      VALUES ('ST', ${channel}, ${tg}, ${chat}, ${zalo}, 'u', 'farmer', 'xin chào')`
    await insert('telegram', 1, 1, null)
    await insert('zalo', null, null, user)
    await expect(insert('zalo', 1, 1, user)).rejects.toThrow()
    await expect(insert('telegram', 1, 1, user)).rejects.toThrow()
    await expect(insert('zalo', null, null, null)).rejects.toThrow()
    await prisma.$executeRaw`DELETE FROM platform.assistant_requests WHERE user_id = 'u' AND text = 'xin chào'`
  })

  it('keeps the app id and signing key when the relay saves refreshed tokens', async () => {
    const tokens = { accessTokenEnc: 'a', refreshTokenEnc: 'r', expiresAt: new Date('2026-12-02T00:00:00Z') }
    await creds.saveCredentials({ ...tokens, appId: '1234', webhookSecretEnc: 'enc-secret' }, 'admin')
    await creds.saveCredentials({ ...tokens, accessTokenEnc: 'a2' }, 'service:zalo')
    expect(await creds.credentials()).toMatchObject({ accessTokenEnc: 'a2', appId: '1234', webhookSecretEnc: 'enc-secret' })
  })
})
