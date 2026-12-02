// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { AuthManagementPort, MemberData } from '@/domain/auth/ports/auth-management.port'
import type { StaffSyncRepository } from '@/domain/agent/ports/StaffSyncRepository'
import { formatAssigneeRef, type AssigneeKind } from '@/domain/agent/staff-assignee'
import { PolicyCheckUnavailableError } from '@/domain/errors'
import { logger } from '@/lib/logger'

const CACHE_MS = 5 * 60_000
const ROLES = ['manager', 'officer'] as const

export interface Assignee {
  kind: AssigneeKind
  /** The payload and API form: `user:<id>` or the staff_ref. */
  ref: string
  name: string
  role?: 'officer' | 'manager'
  department?: string | null
}

type Cached = { at: number; members: MemberData[] }
/** Shared by every directory in the process, keyed by cooperative and role, so cooperatives never mix. */
const sharedCache = new Map<string, Cached>()

/** Who a task can be given to in one cooperative: its active officers and managers, and its active staff-app roster. */
export class StaffAssigneeDirectory {
  constructor(
    private readonly auth: Pick<AuthManagementPort, 'listUsersByRole'>,
    private readonly staff: Pick<StaffSyncRepository, 'activeRoster'>,
    private readonly now: () => number = Date.now,
    private readonly cache: Map<string, Cached> = sharedCache
  ) {}

  /** Users first (managers before officers), then the roster. A Keycloak failure leaves the roster part only. */
  async list(htxCode: string): Promise<Assignee[]> {
    const [users, roster] = await Promise.all([this.users(htxCode), this.staff.activeRoster(htxCode)])
    return [
      ...users,
      ...roster.map((s) => ({ kind: 'roster' as const, ref: formatAssigneeRef('roster', s.staffRef), name: s.name, department: s.department })),
    ]
  }

  /** The active officers and managers, or PolicyCheckUnavailableError when Keycloak cannot be asked (a caller must not treat that as "not found"). */
  async usersStrict(htxCode: string): Promise<Assignee[]> {
    const seen = new Set<string>()
    const out: Assignee[] = []
    try {
      for (const role of ROLES) {
        for (const m of await this.members(htxCode, role)) {
          if (!m.is_active || seen.has(m.id)) continue
          seen.add(m.id)
          out.push({ kind: 'user', ref: formatAssigneeRef('user', m.id), name: m.full_name, role })
        }
      }
    } catch (error) {
      logger.info('warning: staff assignee directory: Keycloak unavailable', { error: error instanceof Error ? error.message : String(error), htxCode })
      throw new PolicyCheckUnavailableError()
    }
    return out
  }

  private async users(htxCode: string): Promise<Assignee[]> {
    try {
      return await this.usersStrict(htxCode)
    } catch (error) {
      if (error instanceof PolicyCheckUnavailableError) return []
      throw error
    }
  }

  private async members(htxCode: string, role: (typeof ROLES)[number]): Promise<MemberData[]> {
    const key = `${htxCode}\u0000${role}`
    const hit = this.cache.get(key)
    if (hit && this.now() - hit.at < CACHE_MS) return hit.members
    const members = await this.auth.listUsersByRole(role, htxCode)
    this.cache.set(key, { at: this.now(), members })
    return members
  }
}
