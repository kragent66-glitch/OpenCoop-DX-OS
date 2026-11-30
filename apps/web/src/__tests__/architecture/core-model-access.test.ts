/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import fs from 'node:fs'
import path from 'node:path'

// A ratchet: a page or route reads a core table through the gateway (so Hasura decides what the role sees), not with Prisma.
// The count of direct `prisma.<core model>` call sites may only go down, and the test fails on a lower count too; lower RECORDED_CALL_SITES when you move one.
// 30 before the gateway reads of notifications, bulletins and the cooperative profile (v2 phase 2, task 6).
const RECORDED_CALL_SITES = 27

const WEB = path.resolve(__dirname, '../../..')
const SRC = path.join(WEB, 'src')
// Outside src/infrastructure, which holds the repositories. One reason per entry.
const ALLOWED = [
  'lib/api/tenant-guard.ts', // the cooperative check of every route runs before any gateway call
  'app/api/seed-farmer/', // seed data for a demo farmer
  'app/api/internal/telegram/', // the bot reaches the app with a service key, not a user token
  'application/telegram/', // Telegram tools and actions act for the linked user without a Keycloak token
]

function coreModels(): string[] {
  const schema = fs.readFileSync(path.join(WEB, 'prisma/schema.prisma'), 'utf8')
  const names = Array.from(schema.matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm))
    .filter((match) => match[2].includes('@@schema("core")'))
    .map((match) => match[1])
  return names.map((name) => name[0].toLowerCase() + name.slice(1))
}

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(full)
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : []
  })
}

function callSites() {
  const pattern = new RegExp(`\\bprisma\\.(${coreModels().join('|')})\\b`, 'g')
  const files = sourceFiles(SRC)
    .map((file) => path.relative(SRC, file).split(path.sep).join('/'))
    .filter((file) => !file.startsWith('infrastructure/') && !ALLOWED.some((allowed) => file.startsWith(allowed)))
  const sites = files.flatMap((file) => {
    const found = fs.readFileSync(path.join(SRC, file), 'utf8').match(pattern) ?? []
    return found.map((call) => `${file}: ${call}`)
  })
  return { files, sites }
}

describe('direct Prisma reads of core tables', () => {
  test('the scan sees the eight core models and the source tree', () => {
    expect(coreModels().sort()).toEqual(
      ['bulletin', 'chatHistory', 'fxRate', 'household', 'htxMembership', 'htxProfile', 'marketData', 'notification']
    )
    expect(callSites().files.length).toBeGreaterThan(300)
  })

  test('the call sites outside the repositories and the allow-list equal the record', () => {
    const { sites } = callSites()
    // Equality: a move that lowers the count must lower the record too, or the slack could be spent again unnoticed.
    const verdict =
      sites.length === RECORDED_CALL_SITES
        ? 'as recorded'
        : `${sites.length} call sites, recorded ${RECORDED_CALL_SITES}: ${sites.length < RECORDED_CALL_SITES ? 'lower RECORDED_CALL_SITES to the count' : 'move the new read to the gateway'}\n${sites.join('\n')}`
    expect(verdict).toBe('as recorded')
  })
})
