// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { z } from 'zod'
import type { Intent } from '../chat/types'

const replyViSchema = z.string().trim().min(1).max(300).optional()

const intentSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('tool'), name: z.string().min(1).max(64), args: z.record(z.unknown()).optional(), reply_vi: replyViSchema, reset: z.boolean().optional() }),
  z.object({ type: z.literal('action'), name: z.string().min(1).max(80), args: z.record(z.unknown()).optional(), reply_vi: replyViSchema, reset: z.boolean().optional() }),
  z.object({ type: z.literal('unknown'), reply_vi: replyViSchema, reset: z.boolean().optional() }),
])

/** Validates what A7 returned (contract C7). A bad shape counts as unknown. */
export function parseAssistantIntent(raw: unknown): Intent {
  const parsed = intentSchema.safeParse(raw)
  if (!parsed.success) return { type: 'unknown' }
  const extra = {
    ...(parsed.data.reply_vi ? { replyVi: parsed.data.reply_vi } : {}),
    ...(parsed.data.reset ? { reset: true } : {}),
  }
  if (parsed.data.type === 'unknown') return { type: 'unknown', ...extra }
  return { type: parsed.data.type, name: parsed.data.name, args: parsed.data.args ?? {}, ...extra }
}
