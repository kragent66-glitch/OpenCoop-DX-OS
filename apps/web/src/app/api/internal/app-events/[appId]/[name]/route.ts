// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { createHash, timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { AppsActorClient } from '@/application/agent/app-actions/apps-actor-client'
import { deliverAppEvent, type DeliverEventDeps } from '@/application/apps/events/deliver-app-event'
import { findOutboxRow } from '@/infrastructure/db/outbox/find-outbox-row'
import { PrismaInstalledAppRepository } from '@/infrastructure/db/repositories/prisma-installed-app-repository'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({ id: z.union([z.string(), z.number().int().nonnegative()]).transform(String).pipe(z.string().regex(/^[0-9]{1,19}$/)) })
const NAME_RE = /^[a-z][a-z0-9-]{1,30}$/
const APP_ID_RE = /^[a-z][a-z0-9-]{0,62}$/

const installedApps = new PrismaInstalledAppRepository()
const actor = new AppsActorClient()

const deps: DeliverEventDeps = {
  findManifest: (appId) => installedApps.findManifest(appId),
  isEnabledFor: (appId, htxCode) => installedApps.isEnabledFor(appId, htxCode),
  findOutboxRow,
  send: (call) => actor.event(call),
}

const sha = (value: string) => createHash('sha256').update(value, 'utf8').digest()

/** Constant time; an empty `DXOS_OUTBOX_SECRET` refuses everything. */
function outboxAuthorized(req: Request): boolean {
  const expected = process.env.DXOS_OUTBOX_SECRET
  const given = req.headers.get('x-dxos-outbox-secret')
  return Boolean(expected) && given !== null && timingSafeEqual(sha(given), sha(expected as string))
}

const MAX_BODY_BYTES = 16 * 1024

const refuse = (status: number, code: string) => NextResponse.json({ error: { code, message: code } }, { status })

/** At most 16 KB, by the declared length and again by what was read; anything else is null. */
async function cappedJson(request: Request): Promise<unknown> {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return null
  const text = await request.text().catch(() => '')
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) return null
  try { return JSON.parse(text) } catch { return null }
}

async function deliver(request: Request, context: { params: Promise<{ appId: string; name: string }> }) {
  if (!outboxAuthorized(request)) return refuse(401, 'OUTBOX_SECRET_INVALID')
  const { appId, name } = await context.params
  const parsed = bodySchema.safeParse(await cappedJson(request))
  if (!APP_ID_RE.test(appId) || !NAME_RE.test(name) || !parsed.success) return refuse(422, 'INVALID_REQUEST')
  const result = await deliverAppEvent(deps, appId, name, parsed.data.id)
  return NextResponse.json(result.body, { status: result.http })
}

export const POST = withErrorHandler(deliver)
