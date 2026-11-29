// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { auth } from '@/auth'
import { ForbiddenError, NoHtxError, UnauthorizedError } from '@/domain/errors'
import { heldRoles, type HumanRole } from '@/lib/auth/roles'
import { hasPack } from '@/domain/packs/packs'
import { packForPath } from '@/domain/packs/pack-paths'
import { requestPathname } from '@/lib/navigation/request-pathname'
import { PrismaMembershipRepository } from '@/infrastructure/db/auth/PrismaMembershipRepository'
import { PrismaHtxProfileRepository } from '@/infrastructure/db/farm/PrismaHtxProfileRepository'

export type Tenant = {
  userId: string
  /** The active role. `platform_admin` never reaches a Tenant: it has no HTX. */
  role: Exclude<HumanRole, 'platform_admin'>
  htxCode: string
  htxProfileId: string
  /** Display name from the session, copied onto records that show who acted (a settlement period). */
  userName?: string
  /** Packs of the cooperative row already loaded for this request. */
  enabledPacks?: string[]
}

/** The signed-in user and their HTX. Throws rather than ever falling back to another HTX. */
export async function requireTenant(): Promise<Tenant> {
  const session = await auth()
  const user = session?.user
  if (!user?.id) throw new UnauthorizedError()
  if (!user.role || user.role === 'platform_admin') throw new ForbiddenError('Forbidden')
  if (!user.htxCode) throw new NoHtxError()

  const htx = await new PrismaHtxProfileRepository().findByCode(user.htxCode)
  if (!htx) throw new NoHtxError()

  // Product scope, not a security layer: a cooperative without the pack that owns this API gets 403 (the packs come from the row just loaded).
  const pathname = requestPathname()
  const pack = pathname ? packForPath(pathname) : null
  if (pack && !hasPack(htx.enabledPacks ?? [], pack)) throw new ForbiddenError('Gói ngành chưa được bật cho HTX này', 'PACK_NOT_ENABLED')

  // Keeps htx_memberships in line with the token's roles; it never throws and never blocks the request.
  await new PrismaMembershipRepository().sync(user.id, htx.id, heldRoles(user))

  return { userId: user.id, role: user.role, htxCode: user.htxCode, htxProfileId: htx.id, userName: user.name ?? undefined, enabledPacks: htx.enabledPacks }
}
