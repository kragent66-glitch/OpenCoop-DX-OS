// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { AppsActorClient } from '@/application/agent/app-actions/apps-actor-client'
import { relayAppRead, type RelayReadDeps } from '@/application/apps/reads/relay-app-read'
import { ForbiddenError, ValidationError } from '@/domain/errors'
import { PrismaInstalledAppRepository } from '@/infrastructure/db/repositories/prisma-installed-app-repository'
import { requireAppCaller } from '@/lib/api/internal-app-auth'
import { createIpLimiter } from '@/lib/ip-rate-limit'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

export const dynamic = 'force-dynamic'

const NAME_RE = /^[a-z][a-z0-9-]{1,30}$/
const APP_ID_RE = /^[a-z][a-z0-9-]{0,62}$/

const installedApps = new PrismaInstalledAppRepository()
const actor = new AppsActorClient()
// shortcut: per-process, like the public limiter; move to a shared store when web runs more than one instance
const limited = createIpLimiter({ max: 600, windowMs: 60_000, maxKeys: 10_000 })

const deps: RelayReadDeps = {
  findManifest: (appId) => installedApps.findManifest(appId),
  isEnabledFor: (appId, htxCode) => installedApps.isEnabledFor(appId, htxCode),
  isLimited: (key) => limited(key),
  read: (call) => actor.read(call),
}

async function read(request: Request, context: { params: Promise<{ appId: string; provider: string; name: string }> }) {
  const { appId, provider, name } = await context.params
  const caller = await requireAppCaller(request, appId, 'reads')
  if (caller.mode === 'user') throw new ForbiddenError('USER_MODE_NOT_ALLOWED', 'USER_MODE_NOT_ALLOWED') // C5: the cooperative comes from X-Dxos-Htx only
  if (!APP_ID_RE.test(provider) || !NAME_RE.test(name)) throw new ValidationError('Invalid read')
  const result = await relayAppRead(deps, caller.manifest, caller, provider, name, new URL(request.url).search.slice(1))
  return NextResponse.json(result.body, { status: result.http })
}

export const GET = withErrorHandler(read)
