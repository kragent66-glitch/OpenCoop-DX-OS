// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { ValidationError } from '@/domain/errors'
import { isPackId } from '@/domain/packs/packs'
import { prisma } from '@/infrastructure/db/prisma.client'
import { PrismaHtxProfileRepository } from '@/infrastructure/db/repositories/PrismaHtxProfileRepository'
import { requirePlatformAdmin } from '@/lib/api/platform'
import { jsonBody } from '@/lib/api/route-helpers'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

/** The platform admin sets the industry packs of one cooperative. Switching a pack off deletes no data. */
async function setPacks(request: Request, { params }: { params: { code: string } }) {
  const { userId } = await requirePlatformAdmin()
  const body = await jsonBody(request)
  const packs = body && typeof body === 'object' && !Array.isArray(body) ? (body as { packs?: unknown }).packs : undefined
  if (!Array.isArray(packs)) throw new ValidationError('packs phải là một danh sách')
  for (const pack of packs) {
    if (!isPackId(pack)) throw new ValidationError(`Gói không có trong danh mục: ${String(pack)}`)
  }
  if (new Set(packs).size !== packs.length) throw new ValidationError('packs có gói bị lặp')
  const saved = await new PrismaHtxProfileRepository(prisma).setPacks(params.code, packs, `user:${userId}`)
  return NextResponse.json({ data: { htx_code: params.code, packs: saved } })
}

export const PUT = withErrorHandler(setPacks)
