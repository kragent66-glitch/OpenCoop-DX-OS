// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { zaloLinkService } from '@/application/zalo/zalo-services'
import { requireTenant } from '@/lib/api/tenant'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

/** A single-use code for the signed-in member to send to the OA. Shown once; only its hash is stored. */
async function postZaloLink() {
  const tenant = await requireTenant()
  const session = await auth()
  const { code, expiresAt } = await zaloLinkService().createUserCode({
    userId: tenant.userId,
    userName: session?.user?.name ?? null,
    role: tenant.role,
    htxCode: tenant.htxCode,
  })
  return NextResponse.json({ data: { code, expires_at: expiresAt.toISOString() } }, { status: 201 })
}

async function deleteZaloLink() {
  const tenant = await requireTenant()
  return NextResponse.json({ data: { unlinked: await zaloLinkService().unlink(tenant.userId) } })
}

export const POST = withErrorHandler(postZaloLink)
export const DELETE = withErrorHandler(deleteZaloLink)
