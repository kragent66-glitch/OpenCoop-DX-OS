// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { redirect } from 'next/navigation'
import { hasPack } from '@/domain/packs/packs'
import { packForPath } from '@/domain/packs/pack-paths'
import { requestPathname } from './request-pathname'
import type { Role } from './role-menus'

/** A cooperative without the pack that owns this page goes to its role's dashboard (a bookmark or typed address). */
export function redirectIfPackMissing(role: Role, packs: readonly string[]): void {
  const pathname = requestPathname()
  const pack = pathname ? packForPath(pathname) : null
  if (pack && !hasPack(packs, pack)) redirect(`/${role}/dashboard`)
}
