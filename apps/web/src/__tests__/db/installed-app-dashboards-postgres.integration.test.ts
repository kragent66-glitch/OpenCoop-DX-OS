/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Runs against a throwaway Postgres with platform/postgres/init/*.sql applied, and only when APP_CORE_TEST_DATABASE_URL is set.
// It deletes the rows it creates (app id `dash-it`).

export {}

const url = process.env.APP_CORE_TEST_DATABASE_URL
if (url && !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
  throw new Error('APP_CORE_TEST_DATABASE_URL must point at 127.0.0.1 or localhost')
}
const maybe = url ? describe : describe.skip

maybe('the installed-app repository returns the dashboards of the manifest', () => {
  let prisma: import('@prisma/client').PrismaClient
  const dashboards = [{ id: 'tank-overview', title_vi: 'Tổng quan', path: '/dashboards/tank-overview', roles: ['manager'] }]

  beforeAll(async () => {
    process.env.DATABASE_URL = url
    ;({ prisma } = require('@/infrastructure/db/prisma.client'))
    await prisma.$executeRawUnsafe(`DELETE FROM platform.app_enablements WHERE app_id = 'dash-it'`)
    await prisma.$executeRawUnsafe(`DELETE FROM platform.installed_apps WHERE id = 'dash-it'`)
    await prisma.$executeRawUnsafe(
      `INSERT INTO platform.installed_apps (id, name, version, menu, manifest) VALUES ('dash-it', 'Dash', '0.1.0', '[]', $1::jsonb)`,
      JSON.stringify({ dashboards }),
    )
    await prisma.$executeRawUnsafe(`INSERT INTO platform.app_enablements (app_id, htx_code, enabled_by) VALUES ('dash-it', 'ST', 'test')`)
  })

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DELETE FROM platform.app_enablements WHERE app_id = 'dash-it'`)
    await prisma.$executeRawUnsafe(`DELETE FROM platform.installed_apps WHERE id = 'dash-it'`)
    await prisma.$disconnect()
  })

  it('find and list return dashboards; an app without the key gets none', async () => {
    const { PrismaInstalledAppRepository } = require('@/infrastructure/db/repositories/prisma-installed-app-repository')
    const repo = new PrismaInstalledAppRepository()
    expect((await repo.find('dash-it'))?.dashboards).toEqual(dashboards)
    expect((await repo.list('ST')).find((app: { id: string }) => app.id === 'dash-it')?.dashboards).toEqual(dashboards)
    expect((await repo.list('TC')).find((app: { id: string }) => app.id === 'dash-it')).toBeUndefined()
  })
})
