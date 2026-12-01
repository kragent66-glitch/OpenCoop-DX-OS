// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { prisma } from '@/infrastructure/db/prisma.client'
import type { ZaloChoice, ZaloConversation, ZaloConversationRepository } from '@/domain/zalo/ports/ZaloConversationRepository'

type Row = { zalo_user_id: string; htx_code: string; flow: string | null; step: number | null; state: Record<string, unknown>; options: ZaloChoice[]; expires_at: Date }

/** Persistence adapter for `platform.zalo_conversations` (not audited, like the Telegram one). */
export class PrismaZaloConversationRepository implements ZaloConversationRepository {
  async get(zaloUserId: string): Promise<ZaloConversation | null> {
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT zalo_user_id, htx_code, flow, step, state, options, expires_at FROM platform.zalo_conversations WHERE zalo_user_id = ${zaloUserId}`
    const r = rows[0]
    return r ? { zaloUserId: r.zalo_user_id, htxCode: r.htx_code, flow: r.flow, step: r.step, state: r.state ?? {}, options: r.options ?? [], expiresAt: r.expires_at } : null
  }

  async save(c: ZaloConversation): Promise<void> {
    await prisma.$executeRaw`
      INSERT INTO platform.zalo_conversations (zalo_user_id, htx_code, kind, expires_at, flow, step, state, options)
      VALUES (${c.zaloUserId}, ${c.htxCode}, 'flow', ${c.expiresAt}, ${c.flow}, ${c.step}, ${JSON.stringify(c.state)}::jsonb, ${JSON.stringify(c.options)}::jsonb)
      ON CONFLICT (zalo_user_id) DO UPDATE
        SET htx_code = EXCLUDED.htx_code, expires_at = EXCLUDED.expires_at, flow = EXCLUDED.flow, step = EXCLUDED.step,
            state = EXCLUDED.state, options = EXCLUDED.options`
  }

  async delete(zaloUserId: string): Promise<void> {
    await prisma.$executeRaw`DELETE FROM platform.zalo_conversations WHERE zalo_user_id = ${zaloUserId}`
  }
}
