// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { zaloInboundRepository } from '@/application/zalo/zalo-services'
import { requireZaloCaller } from '@/lib/api/internal-zalo-auth'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

const LEASE_SECONDS = 60
const querySchema = z.object({ limit: z.coerce.number().int().min(1).max(10).catch(1) })

/** Images the relay should download: leased for 60 s. The web never fetches a URL a user sent; the relay does, from a fixed host list. */
async function getPendingMedia(request: Request) {
  await requireZaloCaller(request)
  const { limit } = querySchema.parse({ limit: new URL(request.url).searchParams.get('limit') ?? undefined })
  const rows = await zaloInboundRepository().leasePendingMedia(limit, LEASE_SECONDS, new Date())
  return NextResponse.json({ data: { items: rows.map((r) => ({ msg_id: r.msgId, image_url: r.imageUrl })) } })
}

export const GET = withErrorHandler(getPendingMedia)
