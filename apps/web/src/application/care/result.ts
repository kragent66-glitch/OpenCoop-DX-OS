// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { z } from 'zod'

export const CARE_INTENTS = ['product', 'price', 'stock', 'order', 'trace', 'certificate', 'complaint', 'other'] as const
export type CareIntent = (typeof CARE_INTENTS)[number]

/** What agent A13 posts (spec 2.2; any `cited` it sends is ignored: the codes come from the placeholders). The web trusts nothing: an unknown intent becomes `other`, anything unreadable becomes a handoff. */
const careResultSchema = z.object({
  reply_parts: z.array(z.string().max(280)).max(3),
  intent: z.enum(CARE_INTENTS).catch('other'),
  needs_human: z.boolean(),
  quick_replies: z.array(z.string().max(120)).max(5).catch([]),
})
export type CareResult = z.infer<typeof careResultSchema>

export function parseCareResult(raw: unknown): CareResult | null {
  const parsed = careResultSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}
