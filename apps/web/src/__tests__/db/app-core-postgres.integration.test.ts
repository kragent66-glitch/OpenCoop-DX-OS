/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Runs against a throwaway Postgres with platform/postgres/init/*.sql applied (audit and platform schemas; no Prisma
// migration is needed), and only when APP_CORE_TEST_DATABASE_URL is set:
//   APP_CORE_TEST_DATABASE_URL=postgresql://... npx jest src/__tests__/db/app-core-postgres.integration.test.ts
// It never runs in the normal suite, which has no database. It empties platform.app_notifications and audit.file_scans.

export {}

const url = process.env.APP_CORE_TEST_DATABASE_URL
// The suite truncates tables: it runs only against a database on this machine.
if (url && !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
  throw new Error('APP_CORE_TEST_DATABASE_URL must point at 127.0.0.1 or localhost: this suite truncates tables')
}
const maybe = url ? describe : describe.skip

maybe('plugin notification limit and file scan status on a real Postgres', () => {
  let prisma: import('@prisma/client').PrismaClient
  let notifier: import('@/infrastructure/apps/CoreAppNotifier').CoreAppNotifier
  let files: import('@/infrastructure/apps/MinioAppFileStore').MinioAppFileStore

  // What the object store says about the object now (the integration test has no MinIO).
  let object: { etag: string; lastModified: Date } | null = { etag: 'e1', lastModified: new Date('2026-11-30T01:00:00Z') }
  const rows = async (where = 'true') =>
    (await prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM platform.app_notifications WHERE ${where}`))[0].n
  const scan = (key: string, etag: string, status: string, at: string) =>
    prisma.$executeRawUnsafe(
      `INSERT INTO audit.file_scans (bucket, key, etag, status, uploaded_at, scanned_at)
       VALUES ('agrimarket-private', '${key}', '${etag}', '${status}', '2026-11-30T01:00:00Z', '${at}')`,
    )

  beforeAll(() => {
    process.env.DATABASE_URL = url
    ;({ prisma } = require('@/infrastructure/db/prisma.client'))
    const { CoreAppNotifier } = require('@/infrastructure/apps/CoreAppNotifier')
    const { MinioAppFileStore } = require('@/infrastructure/apps/MinioAppFileStore')
    notifier = new CoreAppNotifier({}, {})
    files = new MinioAppFileStore({ statDocument: async () => object } as never)
  })

  beforeEach(async () => {
    object = { etag: 'e1', lastModified: new Date('2026-11-30T01:00:00Z') }
    await prisma.$executeRawUnsafe('TRUNCATE platform.app_notifications, audit.file_scans')
  })

  afterAll(async () => { await prisma.$disconnect() })

  it('the 31st notification of one app for one cooperative inside an hour is refused; another cooperative and another app are not affected', async () => {
    for (let i = 0; i < 30; i++) expect(await notifier.reserve('hello-node', 'TC', `n${i}`, ['in_app'])).toBe(true)
    expect(await notifier.reserve('hello-node', 'TC', 'n30', ['in_app'])).toBe(false)
    expect(await rows(`app_id = 'hello-node' AND htx_code = 'TC'`)).toBe(30)
    expect(await notifier.reserve('hello-node', 'LB', 'x', ['in_app'])).toBe(true)
    expect(await notifier.reserve('other-app', 'TC', 'x', ['in_app'])).toBe(true)
  })

  it('rows older than 60 minutes are outside the window', async () => {
    await prisma.$executeRawUnsafe(
      `INSERT INTO platform.app_notifications (app_id, htx_code, title, channels, created_at)
       SELECT 'hello-node', 'TC', 'old', ARRAY['in_app'], now() - interval '61 minutes' FROM generate_series(1, 30)`,
    )
    expect(await notifier.reserve('hello-node', 'TC', 'new', ['in_app'])).toBe(true)
    await prisma.$executeRawUnsafe(`UPDATE platform.app_notifications SET created_at = now() - interval '59 minutes'`)
    expect(await notifier.reserve('hello-node', 'TC', 'again', ['in_app'])).toBe(false)
  })

  it('concurrent calls cannot pass the limit together', async () => {
    const results = await Promise.all(Array.from({ length: 45 }, (_, i) => notifier.reserve('hello-node', 'TC', `c${i}`, ['telegram'])))
    expect(results.filter(Boolean)).toHaveLength(30)
    expect(await rows(`app_id = 'hello-node' AND htx_code = 'TC'`)).toBe(30)
  })

  it('scan status: no row is pending, a clean row is clean, any other verdict is quarantined', async () => {
    await scan('apps/a/TC/u/ok.jpg', 'e1', 'clean', '2026-11-30T01:00:00Z')
    await scan('apps/a/TC/u/bad.jpg', 'e1', 'infected', '2026-11-30T01:00:00Z')
    await scan('apps/a/TC/u/big.jpg', 'e1', 'unscannable', '2026-11-30T01:00:00Z')
    expect(await files.scanStatus('apps/a/TC/u/ok.jpg')).toBe('clean')
    expect(await files.scanStatus('apps/a/TC/u/bad.jpg')).toBe('quarantined')
    expect(await files.scanStatus('apps/a/TC/u/big.jpg')).toBe('quarantined')
  })

  it('scan status follows the row of the etag the object has now, not the newest row', async () => {
    const key = 'apps/a/TC/u/f.jpg'
    await scan(key, 'e1', 'clean', '2026-11-30T01:00:00Z')
    expect(await files.scanStatus(key)).toBe('clean')
    object = { etag: 'e2', lastModified: new Date('2026-11-30T02:00:00Z') } // the upload URL was used again
    expect(await files.scanStatus(key)).toBe('pending')
    await scan(key, 'e2', 'infected', '2026-11-30T02:00:05Z')
    expect(await files.scanStatus(key)).toBe('quarantined')
  })

  it('a clean row of the current etag with another LastModified is pending; a missing object follows its newest row', async () => {
    const key = 'apps/a/TC/u/g.jpg'
    await scan(key, 'e1', 'clean', '2026-11-30T01:00:00Z')
    object = { etag: 'e1', lastModified: new Date('2026-11-30T05:00:00Z') }
    expect(await files.scanStatus(key)).toBe('pending')
    object = null
    expect(await files.scanStatus(key)).toBe('pending') // gone, newest row clean
    await scan(key, 'e2', 'unscannable', '2026-11-30T03:00:00Z')
    expect(await files.scanStatus(key)).toBe('quarantined') // gone (moved to quarantine), newest row not clean
    expect(await files.scanStatus('apps/a/TC/u/none.jpg')).toBe('pending')
  })

  it('another bucket does not count', async () => {
    await prisma.$executeRawUnsafe(
      `INSERT INTO audit.file_scans (bucket, key, etag, status, uploaded_at) VALUES ('other-bucket', 'apps/a/TC/u/h.jpg', 'e1', 'clean', '2026-11-30T01:00:00Z')`,
    )
    expect(await files.scanStatus('apps/a/TC/u/h.jpg')).toBe('pending')
  })
})
