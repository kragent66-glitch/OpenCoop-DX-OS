/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// Runs against a throwaway Postgres with the init scripts and Prisma migrations applied (`bash scripts/db-integration.sh`),
// and only when APP_AUDIT_TEST_DATABASE_URL is set. Rows it adds are removed at the end.

export {}

const url = process.env.APP_AUDIT_TEST_DATABASE_URL
if (url && !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
  throw new Error('APP_AUDIT_TEST_DATABASE_URL must point at 127.0.0.1 or localhost')
}
const maybe = url ? describe : describe.skip

maybe('audit trail redacts household personal fields (F-03)', () => {
  let prisma: import('@prisma/client').PrismaClient
  const id = 'audit-redact-hh'
  const phone = '0900-redact-test-phone'
  const bankAccount = '999888777666'
  const parcelId = 'audit-redact-parcel'

  type Row = { op: string; old_data: Record<string, unknown> | null; new_data: Record<string, unknown> | null }
  const events = (table: string, rowId: string) =>
    prisma.$queryRawUnsafe<Row[]>(`SELECT op, old_data, new_data FROM audit.events WHERE table_name = $1 AND row_id = $2 ORDER BY id`, table, rowId)

  beforeAll(async () => {
    process.env.DATABASE_URL = url
    ;({ prisma } = require('@/infrastructure/db/prisma.client'))
    await prisma.$executeRawUnsafe(
      `INSERT INTO core.households (id, name, phone, address, bank_bin, bank_account, bank_account_name, updated_at)
       VALUES ($1, 'Audit Redact', $2, '12 Test Street', '970436', $3, 'AUDIT REDACT', now())`, id, phone, bankAccount)
  })
  afterAll(async () => {
    // The parcel first: parcels_household_id_fkey is ON DELETE RESTRICT.
    await prisma.$executeRawUnsafe(`DELETE FROM app_tea.parcels WHERE id = $1`, parcelId)
    await prisma.$executeRawUnsafe(`DELETE FROM core.households WHERE id = $1`, id)
    await prisma.$disconnect()
  })

  it('insert stores the marker, never the raw value, and keeps non-personal fields', async () => {
    const [insert] = await events('households', id)
    expect(insert.op).toBe('INSERT')
    expect(insert.new_data).toMatchObject({ id, name: 'Audit Redact', phone: '<redacted>', address: '<redacted>', bank_bin: '<redacted>', bank_account: '<redacted>', bank_account_name: '<redacted>' })
    const text = JSON.stringify(insert)
    for (const raw of [phone, bankAccount, '12 Test Street', '970436', 'AUDIT REDACT']) expect(text).not.toContain(raw)
  })

  it('an update that changes only the phone lists exactly the phone', async () => {
    await prisma.$executeRawUnsafe(`UPDATE core.households SET phone = '0900-redact-phone-only' WHERE id = $1`, id)
    const update = (await events('households', id)).pop()!
    expect(update.op).toBe('UPDATE')
    expect(update.new_data?._redacted_changed).toEqual(['phone'])
    expect(JSON.stringify(update)).not.toContain('0900-redact-phone-only')
  })

  it('null stays null and update lists only the redacted fields that changed', async () => {
    await prisma.$executeRawUnsafe(`UPDATE core.households SET phone = '0900-redact-changed', bank_bin = NULL WHERE id = $1`, id)
    const rows = await events('households', id)
    const update = rows[rows.length - 1]
    expect(update.op).toBe('UPDATE')
    expect(update.old_data?.phone).toBe('<redacted>')
    expect(update.new_data?.phone).toBe('<redacted>')
    expect(update.new_data?.bank_bin).toBeNull()
    expect(update.new_data?._redacted_changed).toEqual(['phone', 'bank_bin'])
    expect(JSON.stringify(update)).not.toContain('0900-redact-changed')
    // A change to a non-personal field lists nothing.
    await prisma.$executeRawUnsafe(`UPDATE core.households SET name = 'Audit Redact 2' WHERE id = $1`, id)
    const last = (await events('households', id)).pop()!
    expect(last.new_data?._redacted_changed).toEqual([])
  })

  it('other audited tables are unchanged and the chain still verifies', async () => {
    await prisma.$executeRawUnsafe(
      `INSERT INTO app_tea.parcels (id, parcel_code, household_id, crop_type, area_ha, updated_at) VALUES ($1, 'AUDIT-RED-P', $2, 'tea', 1, now())`,
      parcelId, id)
    const [insert] = await events('parcels', parcelId)
    expect(insert.new_data).toMatchObject({ id: parcelId, household_id: id })
    expect(JSON.stringify(insert.new_data)).not.toContain('<redacted>')
    expect(insert.new_data).not.toHaveProperty('_redacted_changed')
    // Only this suite's own events (other suites tamper with the shared chain): each stored hash matches its row's columns.
    const [{ bad }] = await prisma.$queryRawUnsafe<{ bad: bigint }[]>(
      `SELECT count(*) AS bad FROM audit.events
        WHERE ((table_name = 'households' AND row_id = $1) OR (table_name = 'parcels' AND row_id = $2))
          AND hash IS DISTINCT FROM audit.event_hash(prev_hash, id, occurred_at, source, table_name, op, row_id, actor, old_data, new_data)`,
      id, parcelId)
    expect(Number(bad)).toBe(0)
  })
})
