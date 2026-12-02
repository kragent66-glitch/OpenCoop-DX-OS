// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { logger } from '@/lib/logger'

export interface OutboxRow {
  /** The outbox id is a bigint: a decimal string end to end. */
  id: string
  occurred_at: string
  htx_code: string | null
  topic: string
  subject: string | null
  payload: Record<string, unknown>
}

export interface DeliverEventDeps {
  findManifest(appId: string): Promise<Record<string, unknown> | null>
  isEnabledFor(appId: string, htxCode: string): Promise<boolean>
  findOutboxRow(id: string): Promise<OutboxRow | null>
  /** Posts the row to the app and returns its HTTP status; a transport failure throws. */
  send(call: { appId: string; path: string; row: OutboxRow & { htx_code: string } }): Promise<number>
}

export type DeliverEventResult =
  | { http: 200; body: { delivered: true } | { skipped: true; reason: string } }
  | { http: 422 | 503; body: { error: { code: string; message: string } } }

const MAX_BIGINT = BigInt('9223372036854775807')
const invalid: DeliverEventResult = { http: 422, body: { error: { code: 'INVALID_REQUEST', message: 'INVALID_REQUEST' } } }
const skipped = (reason: string): DeliverEventResult => ({ http: 200, body: { skipped: true, reason } })

/** `prefix.*` matches `prefix.<anything>`; any other pattern is an exact topic. */
const topicMatches = (pattern: string, topic: string) => (pattern.endsWith('.*') ? topic.startsWith(pattern.slice(0, -1)) : pattern === topic)

function receiver(manifest: Record<string, unknown>, name: string): { on: string[]; path: string } | null {
  const items = (manifest.events as { receive?: unknown } | undefined)?.receive
  if (!Array.isArray(items)) return null
  const found = items.find((i) => (i as { name?: unknown })?.name === name) as { on?: unknown; path?: unknown } | undefined
  if (!found || !Array.isArray(found.on) || typeof found.path !== 'string') return null
  return { on: found.on.filter((t): t is string => typeof t === 'string'), path: found.path }
}

/**
 * Delivers one `core.outbox` event to a receiver of an app (spec 4.2). The request names only the row id: the row, its topic,
 * its cooperative and the app's declaration are all read here, so a forged request can make the web call nothing.
 * Not for this app or cooperative: skipped (the outbox moves on). The app's answer: 2xx delivered, 5xx/408/429 or no
 * answer transient (503), any other 4xx permanent (422).
 */
export async function deliverAppEvent(deps: DeliverEventDeps, appId: string, name: string, eventId: string): Promise<DeliverEventResult> {
  if (BigInt(eventId) > MAX_BIGINT) return invalid
  let row: OutboxRow | null
  try {
    row = await deps.findOutboxRow(eventId)
  } catch (error) {
    // A Postgres invalid-input or range error (class 22) means the id was bad, not that the database is down.
    const sqlState = (error as { meta?: { code?: unknown } })?.meta?.code
    if (typeof sqlState === 'string' && sqlState.startsWith('22')) return invalid
    throw error
  }
  if (!row) return skipped('no_event')
  const htxCode = row.htx_code
  if (!htxCode) return skipped('no_htx')
  const manifest = await deps.findManifest(appId)
  if (!manifest) return skipped('app_not_installed')
  const target = receiver(manifest, name)
  if (!target) return skipped('not_declared')
  if (!target.on.some((pattern) => topicMatches(pattern, row.topic))) return skipped('topic_not_subscribed')
  if (!(await deps.isEnabledFor(appId, htxCode))) return skipped('app_not_enabled')

  let status: number
  try {
    status = await deps.send({ appId, path: target.path, row: { ...row, htx_code: htxCode } })
  } catch (error) {
    logger.error('app-events: delivery failed', { appId, name, eventId, error })
    return { http: 503, body: { error: { code: 'APP_UNREACHABLE', message: 'The app could not be reached' } } }
  }
  if (status >= 200 && status < 300) return { http: 200, body: { delivered: true } }
  if (status >= 500 || status === 408 || status === 429) return { http: 503, body: { error: { code: 'APP_TRANSIENT', message: `The app answered ${status}` } } }
  return { http: 422, body: { error: { code: 'APP_REFUSED', message: `The app answered ${status}` } } }
}
