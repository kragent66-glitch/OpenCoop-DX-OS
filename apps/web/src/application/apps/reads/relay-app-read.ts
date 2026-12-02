// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ForbiddenError } from '@/domain/errors'

export interface RelayReadDeps {
  findManifest(appId: string): Promise<Record<string, unknown> | null>
  isEnabledFor(appId: string, htxCode: string): Promise<boolean>
  /** True once the (consumer, provider, cooperative) key made more than 600 calls in the current minute. */
  isLimited(key: string): boolean
  read(call: { appId: string; path: string; query: string; htxCode: string }): Promise<{ status: number; body: unknown }>
}

export type RelayReadResult = { http: number; body: unknown }

/** The cooperative is the caller's `X-Dxos-Htx`; a query naming another one is dropped, in any case. */
const withoutHtx = (query: string) => {
  const kept = new URLSearchParams()
  new URLSearchParams(query).forEach((value, key) => { if (!['htx_code', 'htx'].includes(key.toLowerCase())) kept.append(key, value) })
  return kept.toString()
}

const denied = (code: string) => new ForbiddenError(code, code)

const list = (manifest: Record<string, unknown>, key: 'provide' | 'use'): Record<string, unknown>[] => {
  const items = (manifest.reads as Record<string, unknown> | undefined)?.[key]
  return Array.isArray(items) ? (items as Record<string, unknown>[]) : []
}

/**
 * One app reads from another through the web (C5). Both sides must have declared the pair and be enabled for the
 * cooperative the consumer's call carries; the provider is asked for that cooperative only, never for the one in the query.
 */
export async function relayAppRead(deps: RelayReadDeps, consumerManifest: Record<string, unknown>, consumer: { appId: string; htxCode: string }, provider: string, name: string, query: string): Promise<RelayReadResult> {
  if (!list(consumerManifest, 'use').some((u) => u.app === provider && u.name === name)) throw denied('READ_NOT_DECLARED')
  const providerManifest = await deps.findManifest(provider)
  const path = providerManifest ? list(providerManifest, 'provide').find((p) => p.name === name)?.path : undefined
  if (typeof path !== 'string') throw denied('READ_NOT_DECLARED')
  if (!(await deps.isEnabledFor(provider, consumer.htxCode))) throw denied('APP_NOT_ENABLED')
  if (deps.isLimited(`${consumer.appId}|${provider}|${consumer.htxCode}`)) {
    return { http: 429, body: { error: { code: 'RATE_LIMITED', message: 'At most 600 reads a minute for one pair of apps and one cooperative' } } }
  }
  try {
    const { status, body } = await deps.read({ appId: provider, path, query: withoutHtx(query), htxCode: consumer.htxCode })
    // The provider's own 401/403 is its fault, not the consumer's: the consumer must not read it as its own refusal.
    if (status === 401 || status === 403) return { http: 502, body: { error: { code: 'PROVIDER_FAILED', message: 'The provider app refused the read' } } }
    return { http: status, body }
  } catch {
    return { http: 502, body: { error: { code: 'PROVIDER_FAILED', message: 'The provider app did not answer in time or answered badly' } } }
  }
}
