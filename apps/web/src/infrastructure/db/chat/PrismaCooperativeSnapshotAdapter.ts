// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { CooperativeSnapshot, CooperativeSnapshotPort } from '@/domain/chatbot/ports/CooperativeSnapshotPort'
import { formatCooperativeSnapshot, type SnapshotRole } from '@/domain/chatbot/cooperative-snapshot'
import { loadDirectorBoard } from '@/lib/board/director-board-data'
import { prisma } from '@/infrastructure/db/prisma.client'
import { PrismaHtxProfileRepository } from '@/infrastructure/db/repositories/PrismaHtxProfileRepository'

/** The caller's HTX board as text; the officer reads the head's board without its money. */
export class PrismaCooperativeSnapshotAdapter implements CooperativeSnapshotPort {
  constructor(private readonly role: SnapshotRole) {}

  async loadSnapshot(htxCode: string, now: Date): Promise<CooperativeSnapshot | null> {
    const profile = await new PrismaHtxProfileRepository(prisma).getProfile(htxCode)
    if (!profile) return null
    const board = await loadDirectorBoard(profile.id, now, this.role === 'accountant' ? 'accountant' : 'manager')
    return {
      htxCode,
      htxName: profile.name,
      asOfVi: board.today,
      summaryTextVi: formatCooperativeSnapshot(board, this.role),
      sources: ['Bảng điều hành HTX'],
    }
  }
}
