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

  it('cs outbox: leases due rows once, retries with a backoff, ends as sent, failed or skipped, and a lease that ended is taken again', async () => {
    const { PrismaZaloCsOutboxRepository } = require('@/infrastructure/db/zalo/PrismaZaloCsOutboxRepository')
    const cs = new PrismaZaloCsOutboxRepository()
    const text = `Đã ghi: cho ăn ${run}`
    await cs.insert([{ htxCode: 'ST', zaloUserId: user, kind: 'result', text }, { htxCode: 'ST', zaloUserId: user, kind: 'chat', text: `${text} 2` }])
    type CsRow = { id: string; text: string; attempts: number; zaloUserId: string }
    const mine = (rows: CsRow[]) => rows.filter((r) => r.zaloUserId === user)
    // The container clock may trail this process by a moment: claim a few seconds ahead so both fresh rows are due.
    const first = mine(await cs.claimDue(50, new Date(Date.now() + 5_000), 60))
    expect(first.map((r) => `${r.text}|${r.attempts}`).sort()).toEqual([`${text} 2|1`, `${text}|1`])
    expect(mine(await cs.claimDue(50, new Date(), 60))).toHaveLength(0)
    const [a, b] = first
    await cs.markRetry(a.id, 'HTTP 503', new Date(Date.now() + 3_600_000))
    expect(mine(await cs.claimDue(50, new Date(), 60))).toHaveLength(0)
    // Two hours on: the retried row is due again, and the row whose lease ended is taken again too, each with its second attempt.
    const later = mine(await cs.claimDue(50, new Date(Date.now() + 2 * 3_600_000), 60)).map((r) => [r.id, r.attempts])
    expect(later).toEqual(expect.arrayContaining([[a.id, 2], [b.id, 2]]))
    expect(later).toHaveLength(2)
    await cs.markSent(a.id, 'cs-1')
    await cs.markSkipped(b.id, 'OUT_OF_WINDOW')
    expect(await cs.find(a.id)).toMatchObject({ status: 'sent' })
    expect(await cs.find(b.id)).toMatchObject({ status: 'skipped' })
    await cs.markFailed(b.id, 'x')
    expect(await cs.find(b.id)).toMatchObject({ status: 'failed' })
    await expect(prisma.$executeRaw`INSERT INTO platform.zalo_cs_outbox (htx_code, zalo_user_id, kind, text) VALUES ('ST', ${user}, 'chat', '')`).rejects.toThrow()
    await expect(prisma.$executeRaw`INSERT INTO platform.zalo_cs_outbox (htx_code, zalo_user_id, kind, text) VALUES ('ST', ${user}, 'push', 'x')`).rejects.toThrow()
    await prisma.$executeRaw`DELETE FROM platform.zalo_cs_outbox WHERE zalo_user_id = ${user}`
  })

  it('conversations: save upserts one row per Zalo user with its options, and delete removes it', async () => {
    const { PrismaZaloConversationRepository } = require('@/infrastructure/db/zalo/PrismaZaloConversationRepository')
    const conversations = new PrismaZaloConversationRepository()
    const base = { zaloUserId: user, htxCode: 'ST', flow: 'app.shrimp-farm.record_feeding', step: 0, state: { __source_ref: 'zalo:m1' }, options: [{ value: 'a', label: 'Loại A' }], expiresAt: new Date(NOW.getTime() + 900_000) }
    await conversations.save(base)
    await conversations.save({ ...base, step: 1, state: { feed_type: 'a', __source_ref: 'zalo:m1' }, options: [] })
    expect(await conversations.get(user)).toEqual({ ...base, step: 1, state: { feed_type: 'a', __source_ref: 'zalo:m1' }, options: [] })
    await conversations.delete(user)
    expect(await conversations.get(user)).toBeNull()
  })

  it('assistant requests of the Zalo channel: created, claimed in order and expired with their channel; the Telegram ones still map', async () => {
    const { PrismaAssistantRequestRepository } = require('@/infrastructure/db/telegram/PrismaAssistantRequestRepository')
    const requests = new PrismaAssistantRequestRepository()
    const htx = `Z${run.slice(-6)}`
    const id = await requests.createForZalo({ htxCode: htx, zaloUserId: user, userId: 'u', role: 'farmer', text: 'cho ăn 20 kg' })
    await requests.create({ htxCode: htx, telegramUserId: '42', chatId: '42', userId: 'u2', role: 'farmer', text: 'xin chào' })
    const claimed = await requests.claim(htx, 5, NOW)
    expect(claimed.map((r: { channel: string; zaloUserId: string | null; chatId: string | null }) => [r.channel, r.zaloUserId, r.chatId])).toEqual([['zalo', user, null], ['telegram', null, '42']])
    expect((await requests.find(id))?.channel).toBe('zalo')
    const expired = await requests.expireOlderThan(new Date(Date.now() + 60_000))
    const ours = expired.filter((r: { htxCode: string }) => r.htxCode === htx)
    expect(ours.map((r: { channel: string; zaloUserId: string | null }) => [r.channel, r.zaloUserId])).toEqual(expect.arrayContaining([['zalo', user], ['telegram', null]]))
    await prisma.$executeRaw`DELETE FROM platform.assistant_requests WHERE htx_code = ${htx}`
  })

  it('links of several members are read in one query, and only the active ones', async () => {
    await repo.replaceLink({ zaloUserId: user, userId: `kc-${run}-9`, userName: 'A', role: 'farmer', htxCode: 'ST' }, NOW)
    const links = await repo.activeLinksByUsers([`kc-${run}-9`, `kc-${run}-none`])
    expect(links.map((l: { userId: string }) => l.userId)).toEqual([`kc-${run}-9`])
    expect(await repo.activeLinksByUsers([])).toEqual([])
    await prisma.$executeRaw`DELETE FROM platform.zalo_links WHERE zalo_user_id = ${user}`
    await prisma.$executeRaw`DELETE FROM platform.zalo_conversations WHERE zalo_user_id = ${user}`
  })

  it('platform rows: link_help has no cooperative and is limited to one per Zalo user in 10 minutes; a chat row needs its cooperative', async () => {
    const { PrismaZaloCsOutboxRepository } = require('@/infrastructure/db/zalo/PrismaZaloCsOutboxRepository')
    const cs = new PrismaZaloCsOutboxRepository()
    const who = `help-${run}`
    const since = new Date(Date.now() - 600_000)
    expect(await cs.insertLinkHelp(who, 'Hãy liên kết', since)).toBe(true)
    expect(await cs.insertLinkHelp(who, 'Hãy liên kết', since)).toBe(false)
    expect(await cs.insertLinkHelp(`${who}-2`, 'Hãy liên kết', since)).toBe(true)
    // the same sender after the window: allowed again
    expect(await cs.insertLinkHelp(who, 'Hãy liên kết', new Date(Date.now() + 60_000))).toBe(true)
    const leased = (await cs.claimDue(50, new Date(Date.now() + 5_000), 60)).filter((r: { zaloUserId: string }) => r.zaloUserId.startsWith(who))
    expect(leased.length).toBe(3)
    expect(leased.every((r: { htxCode: string | null; kind: string }) => r.htxCode === null && r.kind === 'link_help')).toBe(true)
    await expect(prisma.$executeRaw`INSERT INTO platform.zalo_cs_outbox (htx_code, zalo_user_id, kind, text) VALUES (NULL, ${who}, 'chat', 'x')`).rejects.toThrow()
    await prisma.$executeRaw`INSERT INTO platform.zalo_cs_outbox (htx_code, zalo_user_id, kind, text) VALUES ('ST', ${who}, 'link_done', 'Đã liên kết')`
    await prisma.$executeRaw`DELETE FROM platform.zalo_cs_outbox WHERE zalo_user_id LIKE ${`${who}%`}`
  })

  it('the DDL moves an existing table: htx_code nullable and the wider kind list, twice in a row', async () => {
    const fs = require('fs')
    const sql: string = fs.readFileSync(require('path').join(process.cwd(), '..', '..', 'platform/postgres/init/10-zalo.sql'), 'utf8')
    const start = sql.indexOf('CREATE TABLE IF NOT EXISTS platform.zalo_cs_outbox')
    const end = sql.indexOf('-- Row audit only on the consents')
    expect(start).toBeGreaterThan(0)
    await prisma.$executeRawUnsafe('DROP TABLE IF EXISTS platform.zalo_cs_outbox_old')
    await prisma.$executeRawUnsafe(`CREATE TABLE platform.zalo_cs_outbox_old (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), htx_code text NOT NULL, kind text NOT NULL CHECK (kind IN ('chat','result','plugin_notify')))`)
    // the statements that follow CREATE TABLE are applied to the old shape too (renamed in the copy), then again
    const upgrade = sql.slice(start, end).replace(/zalo_cs_outbox/g, 'zalo_cs_outbox_old').split('\n').filter((line) => !line.startsWith('--')).join('\n')
    await prisma.$executeRawUnsafe('DROP TABLE platform.zalo_cs_outbox_old')
    await prisma.$executeRawUnsafe(`CREATE TABLE platform.zalo_cs_outbox_old (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), htx_code text NOT NULL, zalo_user_id text NOT NULL DEFAULT 'z', kind text NOT NULL CHECK (kind IN ('chat','result','plugin_notify')), text text NOT NULL DEFAULT 'x', status text NOT NULL DEFAULT 'pending', attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(), lease_until timestamptz, zalo_msg_id text, last_error text, created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz)`)
    for (let i = 0; i < 2; i += 1) for (const statement of upgrade.split(/;\s*\n/).map((x) => x.trim()).filter(Boolean)) await prisma.$executeRawUnsafe(statement)
    await prisma.$executeRawUnsafe(`INSERT INTO platform.zalo_cs_outbox_old (htx_code, kind) VALUES (NULL, 'link_help')`)
    await expect(prisma.$executeRawUnsafe(`INSERT INTO platform.zalo_cs_outbox_old (htx_code, kind) VALUES (NULL, 'chat')`)).rejects.toThrow()
    await prisma.$executeRawUnsafe('DROP TABLE platform.zalo_cs_outbox_old')
  })

  it('expiry by channel: a Zalo-only expiry leaves a Telegram request pending', async () => {
    const { PrismaAssistantRequestRepository } = require('@/infrastructure/db/telegram/PrismaAssistantRequestRepository')
    const requests = new PrismaAssistantRequestRepository()
    const htx = `E${run.slice(-6)}`
    await requests.createForZalo({ htxCode: htx, zaloUserId: user, userId: 'u', role: 'farmer', text: 'a' })
    const tgId = await requests.create({ htxCode: htx, telegramUserId: '42', chatId: '42', userId: 'u2', role: 'farmer', text: 'b' })
    const expired = (await requests.expireOlderThan(new Date(Date.now() + 60_000), 'zalo')).filter((r: { htxCode: string }) => r.htxCode === htx)
    expect(expired.map((r: { channel: string }) => r.channel)).toEqual(['zalo'])
    expect((await requests.find(tgId))?.status).toBe('pending')
    await requests.expireOlderThan(new Date(Date.now() + 60_000))
    expect((await requests.find(tgId))?.status).toBe('expired')
    await prisma.$executeRaw`DELETE FROM platform.assistant_requests WHERE htx_code = ${htx}`
  })

  it('keeps the app id and signing key when the relay saves refreshed tokens', async () => {
    const tokens = { accessTokenEnc: 'a', refreshTokenEnc: 'r', expiresAt: new Date('2026-12-02T00:00:00Z') }
    await creds.saveCredentials({ ...tokens, appId: '1234', webhookSecretEnc: 'enc-secret' }, 'admin')
    await creds.saveCredentials({ ...tokens, accessTokenEnc: 'a2' }, 'service:zalo')
    expect(await creds.credentials()).toMatchObject({ accessTokenEnc: 'a2', appId: '1234', webhookSecretEnc: 'enc-secret' })
  })
})
