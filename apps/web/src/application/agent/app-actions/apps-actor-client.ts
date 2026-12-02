// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { readFile } from 'node:fs/promises'
import { DomainError } from '@/domain/errors'
import { parseEnvFile } from '@/infrastructure/auth/dxos-web-roles.client'
import type { Tenant } from '@/lib/api/tenant'
import type { RequestedBy } from '../action-catalog'
import { AppCheckUnavailableError } from './AppCheckUnavailableError'

// Written by `./dxos apps actor enable`, the same file the Telegram enable uses.
const ROLES_ENV_FILE = '/run/dxos-web/roles.env'
const ACTOR_CLIENT_ID = 'dxos-apps-actor'
const TOKEN_SAFETY_MS = 5_000
const TIMEOUT_MS = 15_000
const CHECK_TIMEOUT_MS = 3_000
const EVENT_TIMEOUT_MS = 8_000 // under the outbox's own 10 s, so a slow app answers the web before the outbox gives up
const READ_TIMEOUT_MS = 5_000
export const READ_MAX_BYTES = 64 * 1024
const NOT_ENABLED = 'Quyền thực hiện đề xuất của ứng dụng chưa được bật. Vui lòng nhờ quản trị viên bật rồi thử lại.'
const APP_REFUSED = 'Ứng dụng không thực hiện được đề xuất này.'

export interface AppActionCall {
  appId: string
  path: string
  body: Record<string, unknown>
  approver: Pick<Tenant, 'userId' | 'role' | 'htxCode'>
  /** Who asked for the draft (an `origin = user` proposal): sent as the four Requested-By headers. */
  requestedBy?: RequestedBy
}

export interface AppCheckCall {
  appId: string
  checksPath: string
  name: string
  payload: Record<string, string | number | boolean>
  /** Whose live role the check runs as: the sender, the approver or the person who enabled autopilot. */
  actor: Pick<Tenant, 'userId' | 'role' | 'htxCode'>
}

export interface AppCheckResult {
  ok: boolean
  reasonVi: string
}

export interface AppEventCall {
  appId: string
  path: string
  /** The canonical outbox row. */
  row: { id: string; occurred_at: string; htx_code: string; topic: string; subject: string | null; payload: Record<string, unknown> }
}

export interface AppReadCall {
  appId: string
  path: string
  /** The consumer's query string without the leading `?`. */
  query: string
  htxCode: string
}

/** A provider read that could not be relayed: the transport failed, the answer was too late, too big or not JSON. */
export class AppReadFailedError extends Error {}

const actingHeaders = (actor: AppCheckCall['actor']) => ({
  'X-DXOS-Acting-Sub': actor.userId,
  'X-DXOS-Acting-Role': actor.role,
  'X-DXOS-Acting-Htx': actor.htxCode,
})

/** Runs an app action as the approver: the `dxos-apps-actor` token plus the three acting headers (C3). */
export class AppsActorClient {
  private token: { value: string; expiresAt: number } | null = null
  private inflight: Promise<string> | null = null

  constructor(
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
    private readonly readFileImpl: (path: string) => Promise<string> = (path) => readFile(path, 'utf8'),
    private readonly env: Record<string, string | undefined> = process.env,
    private readonly now: () => number = () => Date.now()
  ) {}

  private async secret(): Promise<string | null> {
    if (this.env.DXOS_APPS_ACTOR_SECRET) return this.env.DXOS_APPS_ACTOR_SECRET
    try {
      return parseEnvFile(await this.readFileImpl(ROLES_ENV_FILE)).DXOS_APPS_ACTOR_SECRET || null
    } catch {
      return null
    }
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > this.now() + TOKEN_SAFETY_MS) return this.token.value
    // Concurrent callers on a cold cache share one token request; a failure is not kept.
    this.inflight ??= this.fetchToken().finally(() => {
      this.inflight = null
    })
    return this.inflight
  }

  private async fetchToken(): Promise<string> {
    const secret = await this.secret()
    if (!secret) throw new DomainError(NOT_ENABLED)
    const realm = this.env.KEYCLOAK_INTERNAL_URL || 'http://keycloak:8080/realms/agrimarket'
    const res = await this.fetchImpl(`${realm}/protocol/openid-connect/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: ACTOR_CLIENT_ID, client_secret: secret }).toString(),
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`The apps actor token request failed with ${res.status}`)
    const data = (await res.json()) as { access_token: string; expires_in: number }
    this.token = { value: data.access_token, expiresAt: this.now() + data.expires_in * 1000 }
    return data.access_token
  }

  async call(call: AppActionCall): Promise<Record<string, unknown>> {
    const token = await this.accessToken()
    const res = await this.fetchImpl(`${this.env.CORE_GATEWAY_URL}/apps/${call.appId}${call.path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...actingHeaders(call.approver),
        ...(call.requestedBy && {
          'X-DXOS-Requested-By-Sub': call.requestedBy.sub,
          'X-DXOS-Requested-By-Name': encodeURIComponent(call.requestedBy.name),
          'X-DXOS-Requested-By-Role': call.requestedBy.role,
          'X-DXOS-Requested-At': call.requestedBy.at,
        }),
      },
      body: JSON.stringify(call.body),
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (res.ok) return body
    if (res.status >= 400 && res.status < 500) {
      const message = typeof body.message_vi === 'string' && body.message_vi.trim() ? body.message_vi.trim() : APP_REFUSED
      throw new DomainError(message)
    }
    throw new Error(`The app ${call.appId} answered ${res.status}`)
  }

  /**
   * Asks a plugin check (a GET) whether an action may go ahead. Anything but a clean 200 with a boolean `ok` within 3 s,
   * the missing actor secret included, throws AppCheckUnavailableError: the caller must treat that as "could not check".
   */
  async check(call: AppCheckCall): Promise<AppCheckResult> {
    try {
      const token = await this.accessToken()
      const { _labels, ...flat } = call.payload as Record<string, string | number | boolean>
      const query = new URLSearchParams(Object.entries(flat).map(([key, value]) => [key, String(value)])).toString()
      const res = await this.fetchImpl(`${this.env.CORE_GATEWAY_URL}/apps/${call.appId}${call.checksPath.replace(/\/+$/, '')}/${call.name}${query && `?${query}`}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, ...actingHeaders(call.actor) },
        redirect: 'manual',
        cache: 'no-store',
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      })
      if (res.status < 200 || res.status >= 300) throw new Error(`The check answered ${res.status}`)
      const body = (await res.json()) as { ok?: unknown; reason_vi?: unknown } | null
      if (typeof body?.ok !== 'boolean') throw new Error('The check answered without a boolean ok')
      return { ok: body.ok, reasonVi: typeof body.reason_vi === 'string' ? body.reason_vi : '' }
    } catch (cause) {
      throw new AppCheckUnavailableError(undefined, { cause })
    }
  }

  /** Delivers one outbox row to an app (C4) as the system. Returns the app's status; a transport failure or a timeout throws. */
  async event(call: AppEventCall): Promise<number> {
    const token = await this.accessToken()
    const { htx_code: htx } = call.row
    const res = await this.fetchImpl(`${this.env.CORE_GATEWAY_URL}/apps/${call.appId}${call.path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Dxos-Event-Id': call.row.id,
        'X-Dxos-Htx': htx,
        'X-DXOS-Acting-Role': 'system',
        'X-DXOS-Acting-Htx': htx,
      },
      body: JSON.stringify(call.row),
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(EVENT_TIMEOUT_MS),
    })
    await res.body?.cancel().catch(() => undefined)
    return res.status
  }

  /** Reads from a provider app (C5): 5 s, at most 64 KB of JSON; the provider's status is returned with its parsed body. */
  async read(call: AppReadCall): Promise<{ status: number; body: unknown }> {
    try {
      const token = await this.accessToken()
      const res = await this.fetchImpl(`${this.env.CORE_GATEWAY_URL}/apps/${call.appId}${call.path}${call.query && `?${call.query}`}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, 'X-Dxos-Htx': call.htxCode, 'X-DXOS-Acting-Role': 'system', 'X-DXOS-Acting-Htx': call.htxCode },
        redirect: 'manual',
        cache: 'no-store',
        signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      })
      const text = await readCapped(res)
      return { status: res.status, body: JSON.parse(text) }
    } catch (cause) {
      throw new AppReadFailedError('The provider read failed', { cause })
    }
  }
}

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > READ_MAX_BYTES) {
      await reader.cancel().catch(() => undefined)
      throw new Error('The answer is over the cap')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}
