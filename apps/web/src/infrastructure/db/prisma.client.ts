// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { PrismaClient } from '@prisma/client'

// A `schema` parameter in DATABASE_URL makes Prisma pin search_path to that one schema, which hides every table that
// moved to another schema from raw SQL. The web never needs it, so it is dropped: the role's search_path stays in force.
// Not covered, on purpose: a percent-encoded key (`sch%65ma=`) and `options=-c search_path=...`, which pin the path the same way.
export function withoutSchemaParam(url: string | undefined): string | undefined {
  if (!url) return url
  const at = url.indexOf('?')
  if (at < 0) return url
  const kept = url.slice(at + 1).split('&').filter((pair) => pair.split('=')[0] !== 'schema')
  return kept.length ? `${url.slice(0, at)}?${kept.join('&')}` : url.slice(0, at)
}

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient }

function createClient(): PrismaClient {
  const raw = process.env.DATABASE_URL
  const cleaned = withoutSchemaParam(raw)
  if (cleaned !== raw) console.warn('DATABASE_URL carries a "schema" parameter: it is ignored; remove it (it hides tables in other schemas)')
  return new PrismaClient({
    ...(cleaned !== raw ? { datasourceUrl: cleaned } : {}),
    log: process.env.NODE_ENV === 'development'
      ? ['query', 'error', 'warn']
      : ['error'],
  })
}

export const prisma = globalForPrisma.prisma ?? createClient()

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma
}
