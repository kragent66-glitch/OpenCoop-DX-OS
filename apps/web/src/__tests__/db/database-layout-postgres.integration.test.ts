/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Runs against a throwaway Postgres with the init scripts, every migration and the init scripts again (the order of
// `make platform-up`; see scripts/db-integration.sh), and only when LAYOUT_TEST_DATABASE_URL is set:
//   LAYOUT_TEST_DATABASE_URL=postgresql://... npx jest src/__tests__/db/database-layout-postgres.integration.test.ts
// It never runs in the normal suite, which has no database. It inserts one cooperative with a household, a parcel and a
// processing batch and deletes them again.
// It pins where every table lives, so a later task that moves tables between schemas shows what it changed.

import { execFileSync } from 'child_process'
import { readFileSync } from 'fs'
import { join } from 'path'

const url = process.env.LAYOUT_TEST_DATABASE_URL
// The suite writes rows: it runs only against a database on this machine.
if (url && !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
  throw new Error('LAYOUT_TEST_DATABASE_URL must point at 127.0.0.1 or localhost: this suite writes rows')
}
const maybe = url ? describe : describe.skip

const webRoot = join(__dirname, '../../..')
const schemaFile = join(webRoot, 'prisma/schema.prisma')

// model name -> [schema, table], read from schema.prisma (@@map and @@schema; public when there is no @@schema).
function modelTables(): { schema: string; table: string }[] {
  const text = readFileSync(schemaFile, 'utf8')
  return Array.from(text.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)).map(([, name, body]) => ({
    table: body.match(/@@map\("([^"]+)"\)/)?.[1] ?? name,
    schema: body.match(/@@schema\("([^"]+)"\)/)?.[1] ?? 'public',
  }))
}

// The array of platform/postgres/init/03-audit-triggers.sql.
function auditedTables(): string[] {
  const sql = readFileSync(join(webRoot, '../../platform/postgres/init/03-audit-triggers.sql'), 'utf8')
  const list = sql.match(/FOREACH t IN ARRAY ARRAY\[([\s\S]*?)\]/)?.[1] ?? ''
  return Array.from(list.matchAll(/'(\w+)'/g)).map((m) => m[1])
}

// What remains of `prisma migrate diff --script` output once blank lines and SQL comment lines are dropped, one entry per line.
export function driftStatements(output: string): string[] {
  return output.split('\n').map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('--'))
}

maybe('database layout on a real Postgres', () => {
  let prisma: import('@prisma/client').PrismaClient
  const run = String(Date.now())
  const htxCode = `L${run.slice(-5)}`
  const rows = <T>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql)

  beforeAll(() => {
    process.env.DATABASE_URL = url
    ;({ prisma } = require('@/infrastructure/db/prisma.client'))
  })
  afterAll(async () => { await prisma.$disconnect() })

  it('has the table of every model in the schema its @@schema names', async () => {
    const models = modelTables()
    expect(models.length).toBeGreaterThan(30)
    const found = await rows<{ schema: string; table: string }>(
      `SELECT table_schema AS schema, table_name AS "table" FROM information_schema.tables WHERE table_type = 'BASE TABLE'`)
    const have = new Set(found.map((r) => `${r.schema}.${r.table}`))
    expect(models.filter((m) => !have.has(`${m.schema}.${m.table}`)).map((m) => `${m.schema}.${m.table}`)).toEqual([])
  })

  // The role's search_path lists public before core, so a stray public.<table> would shadow the real one for unqualified SQL.
  it('has no table name in more than one of public, core and app_tea', async () => {
    const dup = await rows<{ table: string; schemas: string }>(
      `SELECT table_name AS "table", string_agg(table_schema, ',' ORDER BY table_schema) AS schemas FROM information_schema.tables
        WHERE table_type = 'BASE TABLE' AND table_schema IN ('public', 'core', 'app_tea') GROUP BY table_name HAVING count(*) > 1`)
    expect(dup).toEqual([])
  })

  // After wave 2 schema public keeps only enum types, the two *_refuse_change functions and the migration history
  // (plus tables an extension owns, such as postgis spatial_ref_sys).
  it('leaves no table in public besides _prisma_migrations', async () => {
    const left = await rows<{ table: string }>(
      `SELECT t.tablename AS "table" FROM pg_tables t WHERE t.schemaname = 'public' AND t.tablename <> '_prisma_migrations'
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.deptype = 'e'
                            AND d.objid = (quote_ident(t.schemaname) || '.' || quote_ident(t.tablename))::regclass) ORDER BY 1`)
    expect(left).toEqual([])
  })

  // Spec 7 item 1, exactly: PostGIS keeps spatial_ref_sys in public (the one deviation from "only _prisma_migrations").
  it('holds exactly the expected tables in public, core and app_tea', async () => {
    const at = (schema: string) => rows<{ table: string }>(`SELECT tablename AS "table" FROM pg_tables WHERE schemaname = '${schema}' ORDER BY 1`)
      .then((r) => r.map((x) => x.table).sort())
    const outbox = ['outbox', 'outbox_cursors', 'outbox_failures', 'outbox_subscriptions']
    const modelsIn = (schema: string) => modelTables().filter((m) => m.schema === schema).map((m) => m.table)
    expect(await at('public')).toEqual(['_prisma_migrations', 'spatial_ref_sys'])
    expect(await at('core')).toEqual([...modelsIn('core'), ...outbox].sort())
    expect(modelsIn('core')).toHaveLength(8)
    const tea = await at('app_tea')
    expect(tea).toEqual(modelsIn('app_tea').sort())
    expect(tea).toHaveLength(28)
  })

  // The trigger of a table is looked up in the schema its model names, so the check survives a move of the table.
  const triggersOn = async (tgname: string, tables: string[]) => {
    const schemaOf = new Map(modelTables().map((m) => [m.table, m.schema]))
    const found = await rows<{ schema: string; rel: string; tgname: string }>(
      `SELECT n.nspname AS schema, c.relname AS rel, t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace WHERE NOT t.tgisinternal`)
    return tables.flatMap((table) => {
      const schema = schemaOf.get(table)
      if (!schema) return [`${table}: no model in schema.prisma`]
      const names = found.filter((f) => f.schema === schema && f.rel === table).map((f) => f.tgname)
      return names.includes(tgname) ? [] : [`${schema}.${table}: no ${tgname}`]
    })
  }

  it('captures every audited table with the dxos_audit_row trigger', async () => {
    const tables = auditedTables()
    expect(tables.length).toBeGreaterThan(25)
    expect(await triggersOn('dxos_audit_row', tables)).toEqual([])
  })

  it.each(['member_ledger_entries', 'sales_payments'])('keeps %s append-only', async (table) => {
    expect(await triggersOn(`${table}_append_only`, [table])).toEqual([])
    expect(await triggersOn(`${table}_no_truncate`, [table])).toEqual([])
  })

  it('lists the plot and the batch of a cooperative in telemetry.registered_assets', async () => {
    const htx = await prisma.htxProfile.create({ data: { name: 'HTX layout', address: 'x', crop_types: [], htx_code: htxCode } })
    try {
      const household = await prisma.household.create({ data: { name: 'Hộ L', phone: `09${run.slice(-8)}`, htx_profile_id: htx.id } })
      await prisma.parcel.create({ data: { parcel_code: `PL-${run}`, household_id: household.id, crop_type: 'Chè', area_ha: 1, status: 'TENDING' } })
      await prisma.processingBatch.create({ data: { htx_profile_id: htx.id, batch_code: `${htxCode}-MS-${run}`, processed_on: new Date(), created_by_id: 'off-1' } })
      const assets = await rows<{ asset_kind: string; asset_code: string }>(
        `SELECT asset_kind, asset_code FROM telemetry.registered_assets WHERE tenant_code = '${htxCode}' ORDER BY asset_kind`)
      expect(assets).toEqual([
        { asset_kind: 'batch', asset_code: `${htxCode}-MS-${run}` },
        { asset_kind: 'plot', asset_code: `PL-${run}` },
      ])
    } finally {
      await prisma.processingBatch.deleteMany({ where: { htx_profile_id: htx.id } })
      await prisma.parcel.deleteMany({ where: { household: { htx_profile_id: htx.id } } })
      await prisma.household.deleteMany({ where: { htx_profile_id: htx.id } })
      await prisma.htxProfile.delete({ where: { id: htx.id } })
    }
  })

  // Drift check: `prisma migrate diff` needs no shadow database when it compares a live database with the datamodel. The URL
  // reaches it through DATABASE_URL (the datasource), never through argv.
  // The database and schema.prisma agree exactly except for the four statements named below, so nothing else is tolerated: any
  // other statement fails and the whole output is shown. A later task that has to tolerate a difference must name it here on purpose.
  // Named on purpose: the four tables of platform/postgres/init/15-core-outbox.sql sit in schema core, which schema.prisma covers,
  // but they are made by SQL and have no model (like audit.* and platform.*, which sit outside the schemas Prisma looks at), so
  // the diff wants to drop them. Nothing else is tolerated.
  const OUTBOX_DROPS = ['outbox', 'outbox_cursors', 'outbox_failures', 'outbox_subscriptions'].map((t) => `DROP TABLE "core"."${t}";`)
  it('has no drift between the database and schema.prisma', () => {
    const out = execFileSync('npx', ['prisma', 'migrate', 'diff', '--from-schema-datasource', schemaFile, '--to-schema-datamodel', schemaFile, '--script'],
      { cwd: webRoot, encoding: 'utf8', env: { ...process.env, DATABASE_URL: url } })
    const statements = driftStatements(out).filter((statement) => !OUTBOX_DROPS.includes(statement))
    expect({ statements, output: out }).toEqual({ statements: [], output: out })
  })
})

// Plain tests of the parser: they run without a database.
describe('driftStatements', () => {
  it('finds nothing in the empty-migration output', () => {
    expect(driftStatements('-- This is an empty migration.\n\n')).toEqual([])
  })
  it('returns a CREATE INDEX statement', () => {
    expect(driftStatements('-- CreateIndex\nCREATE INDEX "x_idx" ON "t"("a");\n')).toEqual(['CREATE INDEX "x_idx" ON "t"("a");'])
  })
  it('returns every line of an ALTER TABLE with two clauses', () => {
    expect(driftStatements('ALTER TABLE "t" DROP CONSTRAINT "x",\nADD COLUMN "c" TEXT;')).toEqual(['ALTER TABLE "t" DROP CONSTRAINT "x",', 'ADD COLUMN "c" TEXT;'])
  })
  it('drops a comment line between statements', () => {
    expect(driftStatements('DROP INDEX "a";\n  -- AlterTable\nDROP INDEX "b";\n')).toEqual(['DROP INDEX "a";', 'DROP INDEX "b";'])
  })
})
