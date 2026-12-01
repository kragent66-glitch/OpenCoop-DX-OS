// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { zaloCredentials, zaloLinkService } from '@/application/zalo/zalo-services'
import { zaloInboundAvailable } from '@/application/zalo/inbound-availability'
import { requireTenant } from '@/lib/api/tenant'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

/** A single-use code for the signed-in member to send to the OA. Shown once; only its hash is stored. */
async function postZaloLink() {
  const tenant = await requireTenant()
  // No code while nothing can redeem it: it would be a dead row and a promise the platform cannot keep.
  if (!(await zaloInboundAvailable(zaloCredentials()))) {
    return NextResponse.json({ error: { code: 'ZALO_INBOUND_UNAVAILABLE', message: 'Kết nối Zalo chưa sẵn sàng trên hệ thống này.' } }, { status: 409 })
  }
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
