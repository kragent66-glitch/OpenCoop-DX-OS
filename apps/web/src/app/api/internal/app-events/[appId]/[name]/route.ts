// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { createHash, timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { AppsActorClient } from '@/application/agent/app-actions/apps-actor-client'
import { deliverAppEvent, type DeliverEventDeps, type OutboxRow } from '@/application/apps/events/deliver-app-event'
import { prisma } from '@/infrastructure/db/prisma.client'
import { PrismaInstalledAppRepository } from '@/infrastructure/db/repositories/prisma-installed-app-repository'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({ id: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER) })
const NAME_RE = /^[a-z][a-z0-9-]{1,30}$/
const APP_ID_RE = /^[a-z][a-z0-9-]{0,62}$/

const installedApps = new PrismaInstalledAppRepository()
const actor = new AppsActorClient()

const deps: DeliverEventDeps = {
  findManifest: (appId) => installedApps.findManifest(appId),
  isEnabledFor: (appId, htxCode) => installedApps.isEnabledFor(appId, htxCode),
  findOutboxRow: async (id) => {
    const rows = await prisma.$queryRaw<(Omit<OutboxRow, 'occurred_at'> & { occurred_at: Date })[]>`
      SELECT id::int AS id, occurred_at, htx_code, topic, subject, payload FROM core.outbox WHERE id = ${id}::bigint`
    const r = rows[0]
    return r ? { ...r, occurred_at: r.occurred_at.toISOString(), payload: r.payload ?? {} } : null
  },
  send: (call) => actor.event(call),
}

const sha = (value: string) => createHash('sha256').update(value, 'utf8').digest()

/** Constant time; an empty `DXOS_OUTBOX_SECRET` refuses everything. */
function outboxAuthorized(req: Request): boolean {
  const expected = process.env.DXOS_OUTBOX_SECRET
  const given = req.headers.get('x-dxos-outbox-secret')
  return Boolean(expected) && given !== null && timingSafeEqual(sha(given), sha(expected as string))
}

const refuse = (status: number, code: string) => NextResponse.json({ error: { code, message: code } }, { status })

async function deliver(request: Request, context: { params: Promise<{ appId: string; name: string }> }) {
  if (!outboxAuthorized(request)) return refuse(401, 'OUTBOX_SECRET_INVALID')
  const { appId, name } = await context.params
  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!APP_ID_RE.test(appId) || !NAME_RE.test(name) || !parsed.success) return refuse(422, 'INVALID_REQUEST')
  const result = await deliverAppEvent(deps, appId, name, parsed.data.id)
  return NextResponse.json(result.body, { status: result.http })
}

export const POST = withErrorHandler(deliver)
