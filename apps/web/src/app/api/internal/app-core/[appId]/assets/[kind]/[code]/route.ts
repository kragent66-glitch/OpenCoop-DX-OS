// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { NotFoundError, ValidationError } from '@/domain/errors'
import { MAX_ACTIVE_ASSETS, MAX_ATTRIBUTES_BYTES } from '@/domain/apps/ports/AppAssetRepository'
import { PrismaAppAssetRepository } from '@/infrastructure/db/apps/PrismaAppAssetRepository'
import { requireAppCaller } from '@/lib/api/internal-app-auth'
import { RESERVED_ATTRIBUTES } from '@/domain/standards/ngsi-app-assets'
import { requireOwnedKind } from '@/lib/api/app-assets'
import { jsonBody } from '@/lib/api/route-helpers'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

export const dynamic = 'force-dynamic'

// Unknown keys are stripped: a body with its own htx_code never reaches the repository.
const bodySchema = z.object({
  name_vi: z.string().min(1).max(80),
  attributes: z.record(z.unknown()).default({}),
})

const assets = new PrismaAppAssetRepository()
type Context = { params: Promise<{ appId: string; kind: string; code: string }> }

async function registerAsset(request: Request, context: Context) {
  const { appId, kind, code } = await context.params
  const caller = await requireAppCaller(request, appId, 'telemetry')
  await requireOwnedKind(assets, appId, kind, code)
  const parsed = bodySchema.safeParse(await jsonBody(request))
  if (!parsed.success) throw new ValidationError(`Invalid field '${String(parsed.error.issues[0].path[0] ?? 'body')}'`)
  const { name_vi: name, attributes } = parsed.data
  if (Buffer.byteLength(JSON.stringify(attributes), 'utf8') > MAX_ATTRIBUTES_BYTES) {
    throw new ValidationError("Invalid field 'attributes': at most 4 KB")
  }
  const reserved = RESERVED_ATTRIBUTES.find((key) => key in attributes)
  if (reserved) throw new ValidationError(`Invalid field 'attributes': the key '${reserved}' is reserved`)
  const { created } = await assets.upsert(caller, { kind, code, name, attributes }, MAX_ACTIVE_ASSETS)
  return NextResponse.json({ kind, code, name_vi: name, attributes, active: true }, { status: created ? 201 : 200 })
}

async function deactivateAsset(request: Request, context: Context) {
  const { appId, kind, code } = await context.params
  const caller = await requireAppCaller(request, appId, 'telemetry')
  await requireOwnedKind(assets, appId, kind, code)
  if (!(await assets.deactivate(caller, kind, code))) throw new NotFoundError('Asset not found')
  return new NextResponse(null, { status: 204 })
}

export const PUT = withErrorHandler(registerAsset)
export const DELETE = withErrorHandler(deactivateAsset)
