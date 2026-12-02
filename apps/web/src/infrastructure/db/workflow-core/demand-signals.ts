// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { prisma } from '@/infrastructure/db/prisma.client'

const TOP = 5
const MAX_REQUESTS = 12
const REQUEST_MAX = 120
/** Shown for a product turn stored before the name was kept: never the catalogue id. */
const UNKNOWN_PRODUCT = 'sản phẩm không rõ'

export interface DemandCounts {
  products: { name: string; count: number }[]
  intents: { name: string; count: number }[]
}

export interface DemandSignals {
  sessions: number
  complaints: number
  top_products: { name: string; count: number }[]
  top_intents: { intent: string; count: number }[]
  requests_vi: string[]
}

/** G8: no phone number, id number or email leaves the core. A run of 6+ digits (spaces, dots and dashes between them included) and any email become `***`. */
export function maskCustomerText(text: string): string {
  return text
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '***')
    .replace(/\d(?:[ .-]?\d){5,}/g, '***')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * The most asked products and intents of the `sales` and `cs` sessions of one cooperative in `[from, to)`.
 * One query for the weekly `care.demand_signals` op and for A11's quarter, so there is one way to count.
 */
export async function demandCounts(htxCode: string, from: Date, to: Date): Promise<DemandCounts> {
  // A13's writer stores `intent`, and when the reply names a product, `product` (the catalogue code, never shown) and `product_name`
  // (the rendered name and pack) on each assistant part (`PostgresCareReplyWriter.send`); customer messages carry no intent.
  // Only the first part of an answer counts, so a three-part answer is one question, not three.
  const products = await prisma.$queryRaw<{ name: string; count: number }[]>`
    SELECT coalesce(nullif(m.intent ->> ${'product_name'}::text, ''), ${UNKNOWN_PRODUCT}) AS name, count(*)::int AS count
    FROM platform.chat_messages m JOIN platform.chat_sessions s ON s.id = m.session_id
    WHERE m.htx_code = ${htxCode} AND s.workflow_kind IN ('sales', 'cs') AND m.role = 'assistant' AND m.created_at >= ${from} AND m.created_at < ${to}
      AND NOT EXISTS (
        SELECT 1 FROM platform.chat_messages p
        WHERE p.session_id = m.session_id AND p.turn_index = m.turn_index - 1 AND p.role = 'assistant' AND p.intent IS NOT NULL
      )
      AND m.intent ->> 'product' IS NOT NULL AND m.intent ->> 'product' <> ''
    GROUP BY 1 ORDER BY count DESC, name LIMIT ${TOP}
  `
  const intents = await prisma.$queryRaw<{ name: string; count: number }[]>`
    SELECT lower(m.intent ->> ${'intent'}::text) AS name, count(*)::int AS count
    FROM platform.chat_messages m JOIN platform.chat_sessions s ON s.id = m.session_id
    WHERE m.htx_code = ${htxCode} AND s.workflow_kind IN ('sales', 'cs') AND m.role = 'assistant' AND m.created_at >= ${from} AND m.created_at < ${to}
      AND NOT EXISTS (
        SELECT 1 FROM platform.chat_messages p
        WHERE p.session_id = m.session_id AND p.turn_index = m.turn_index - 1 AND p.role = 'assistant' AND p.intent IS NOT NULL
      )
      AND m.intent ->> 'intent' IS NOT NULL AND m.intent ->> 'intent' <> ''
    GROUP BY 1 ORDER BY count DESC, name LIMIT ${TOP}
  `
  return { products, intents }
}

/** A11's customer demand for a quarter (contract C6): the counts above plus the session totals and masked requests. */
export async function demandSignals(htxCode: string, from: Date, to: Date): Promise<DemandSignals> {
  const { products, intents } = await demandCounts(htxCode, from, to)
  const totals = await prisma.$queryRaw<{ sessions: number; complaints: number }[]>`
    SELECT count(*)::int AS sessions, count(*) FILTER (WHERE handoff_reason = 'complaint')::int AS complaints
    FROM platform.chat_sessions
    WHERE htx_code = ${htxCode} AND workflow_kind IN ('sales', 'cs') AND last_message_at >= ${from} AND last_message_at < ${to}
  `
  const requests = await prisma.$queryRaw<{ request: string }[]>`
    SELECT btrim(summary_parts ->> 'yeu_cau') AS request FROM platform.chat_sessions
    WHERE htx_code = ${htxCode} AND workflow_kind IN ('sales', 'cs') AND last_message_at >= ${from} AND last_message_at < ${to}
      AND nullif(btrim(summary_parts ->> 'yeu_cau'), '') IS NOT NULL
    ORDER BY last_message_at DESC LIMIT ${MAX_REQUESTS}
  `
  return {
    sessions: totals[0]?.sessions ?? 0,
    complaints: totals[0]?.complaints ?? 0,
    top_products: products,
    top_intents: intents.map((i) => ({ intent: i.name, count: i.count })),
    requests_vi: requests.map((r) => maskCustomerText(r.request).slice(0, REQUEST_MAX)).filter((r) => r !== ''),
  }
}
