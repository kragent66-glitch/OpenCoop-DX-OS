// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { PostgresStaffTaskRepository } from '@/infrastructure/db/agent/PostgresStaffTaskRepository'
import { logger } from '@/lib/logger'

/** The viewer's own open tasks for the menu badge. A failure only costs the badge: the shell must still render. */
export async function openTaskBadge(htxCode: string | null | undefined, userId: string | undefined): Promise<number> {
  if (!htxCode || !userId) return 0
  try {
    return await new PostgresStaffTaskRepository().openCountForUser(htxCode, userId)
  } catch (error) {
    logger.error('Open task badge failed', { error: error instanceof Error ? error.message : String(error) })
    return 0
  }
}
