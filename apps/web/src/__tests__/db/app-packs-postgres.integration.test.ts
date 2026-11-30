/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Runs against a throwaway Postgres with platform/postgres/init/*.sql applied, and only when APP_CORE_TEST_DATABASE_URL is set.
// It creates a minimal public.htx_profiles when the Prisma migrations are not applied, and deletes every row it adds
// (apps `pk-tea` and `pk-open`, cooperatives `PK1` with the tea pack and `PK2` without).

export {}

const url = process.env.APP_CORE_TEST_DATABASE_URL
if (url && !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
  throw new Error('APP_CORE_TEST_DATABASE_URL must point at 127.0.0.1 or localhost')
}
const maybe = url ? describe : describe.skip

maybe('an app that declares a pack is visible only to cooperatives that have the pack', () => {
  let prisma: import('@prisma/client').PrismaClient
  type Repo = import('@/infrastructure/db/repositories/prisma-installed-app-repository').PrismaInstalledAppRepository
  let repo: Repo
  const ids = async (htx: string | null) => (await repo.list(htx)).map((app) => app.id).filter((id) => id.startsWith('pk-'))

  const clean = async () => {
    await prisma.$executeRawUnsafe(`DELETE FROM platform.app_enablements WHERE app_id IN ('pk-tea', 'pk-open')`)
    await prisma.$executeRawUnsafe(`DELETE FROM platform.installed_apps WHERE id IN ('pk-tea', 'pk-open')`)
    await prisma.$executeRawUnsafe(`DELETE FROM platform.app_catalog WHERE id IN ('pk-tea', 'pk-open')`)
    await prisma.$executeRawUnsafe(`DELETE FROM htx_profiles WHERE htx_code IN ('PK1', 'PK2')`)
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url
    ;({ prisma } = require('@/infrastructure/db/prisma.client'))
    const { PrismaInstalledAppRepository } = require('@/infrastructure/db/repositories/prisma-installed-app-repository')
    repo = new PrismaInstalledAppRepository()
    await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS htx_profiles (
      id text PRIMARY KEY, name text NOT NULL DEFAULT '', address text NOT NULL DEFAULT '', crop_types text[] NOT NULL DEFAULT '{}',
      htx_code text NOT NULL UNIQUE, enabled_packs text[] NOT NULL DEFAULT '{}', updated_at timestamptz NOT NULL DEFAULT now())`)
    await clean()
    await prisma.$executeRawUnsafe(
      `INSERT INTO htx_profiles (id, name, address, crop_types, htx_code, enabled_packs, updated_at)
       VALUES ('pk-1', 'Tea', 'x', '{}', 'PK1', '{tea-core}', now()), ('pk-2', 'Open', 'x', '{}', 'PK2', '{}', now())`,
    )
    await prisma.$executeRawUnsafe(
      `INSERT INTO platform.installed_apps (id, name, version, menu, manifest) VALUES
         ('pk-tea', 'Tea app', '0.1.0', '[]', $1::jsonb), ('pk-open', 'Open app', '0.1.0', '[]', $2::jsonb)`,
      JSON.stringify({ pack: 'tea-core', agent: { actions: [] } }),
      JSON.stringify({ agent: { actions: [] } }),
    )
    await prisma.$executeRawUnsafe(
      `INSERT INTO platform.app_enablements (app_id, htx_code, enabled_by) VALUES ('pk-tea', '*', 't'), ('pk-open', '*', 't')`,
    )
    await prisma.$executeRawUnsafe(
      `INSERT INTO platform.app_catalog (id, name, version, license, publisher, menu, roles, has_public, pack) VALUES
         ('pk-tea', 'Tea app', '0.1.0', 'MIT', 'p', '[]', '{manager}', false, 'tea-core'),
         ('pk-open', 'Open app', '0.1.0', 'MIT', 'p', '[]', '{manager}', false, NULL)`,
    )
  })

  afterAll(async () => {
    await clean()
    await prisma.$disconnect()
  })

  it('list: a cooperative with the pack sees both apps, one without sees only the sector-neutral app', async () => {
    expect(await ids('PK1')).toEqual(['pk-open', 'pk-tea'])
    expect(await ids('PK2')).toEqual(['pk-open'])
  })

  it('list: a cooperative with no profile row, or none at all, sees only apps without a pack', async () => {
    expect(await ids('NOPE')).toEqual(['pk-open'])
    expect(await ids(null)).toEqual(['pk-open'])
  })

  it('isEnabledFor follows the same rule', async () => {
    expect(await repo.isEnabledFor('pk-tea', 'PK1')).toBe(true)
    expect(await repo.isEnabledFor('pk-tea', 'PK2')).toBe(false)
    expect(await repo.isEnabledFor('pk-tea', 'NOPE')).toBe(false)
    expect(await repo.isEnabledFor('pk-open', 'PK2')).toBe(true)
  })

  it('an enablement for one cooperative is still subject to the pack', async () => {
    await prisma.$executeRawUnsafe(`INSERT INTO platform.app_enablements (app_id, htx_code, enabled_by) VALUES ('pk-tea', 'PK2', 't')`)
    try {
      expect(await repo.isEnabledFor('pk-tea', 'PK2')).toBe(false)
      expect(await ids('PK2')).toEqual(['pk-open'])
    } finally {
      await prisma.$executeRawUnsafe(`DELETE FROM platform.app_enablements WHERE app_id = 'pk-tea' AND htx_code = 'PK2'`)
    }
  })

  it('the store offers the app to a cooperative with the pack and hides it from one without', async () => {
    const { PrismaAppStoreRepository } = require('@/infrastructure/db/repositories/prisma-app-store-repository')
    const store = new PrismaAppStoreRepository()
    const listed = async (htx: string) => (await store.snapshot(htx)).apps.map((app: { id: string }) => app.id).filter((id: string) => id.startsWith('pk-'))
    expect(await listed('PK1')).toEqual(['pk-open', 'pk-tea'])
    expect(await listed('PK2')).toEqual(['pk-open'])
  })

  it('the agent catalogue names, for a pack app, only the cooperatives that have the pack', async () => {
    const { PrismaAppActionRepository } = require('@/infrastructure/db/agent/PrismaAppActionRepository')
    const apps = (await new PrismaAppActionRepository().listAgentApps()) as { appId: string; htxCodes: string[] }[]
    expect(apps.find((app) => app.appId === 'pk-open')?.htxCodes).toEqual(['*'])
    const tea = apps.find((app) => app.appId === 'pk-tea')?.htxCodes ?? []
    expect(tea).toContain('PK1')
    expect(tea).not.toContain('PK2')
    expect(tea).not.toContain('*')
  })
})
