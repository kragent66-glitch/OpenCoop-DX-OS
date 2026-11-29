// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers
// The core client of a plugin (docs/miniapps.md, "Dịch vụ lõi cho app"). Standard library only.
'use strict'

const CORE_PATH = '/api/internal/apps/core'
const TIMEOUT_MS = 5000 // the web proxy gives an app 10 s; the core should answer long before

/**
 * Calls the core as this app. Exactly one mode:
 *  - user mode: pass `authorization` (the user's `Bearer ...` header, unchanged); the core takes the cooperative from the token;
 *  - app mode (background work): pass `htxCode`; the core checks the app is enabled for that cooperative.
 * Resolves `{ status, ok, data }` for any HTTP answer, `data` being the parsed JSON body or null. Rejects when the core does not answer.
 */
async function callCore({ method = 'GET', path, body, authorization, htxCode }) {
  const secret = process.env.DXOS_APP_GATEWAY_SECRET
  if (!secret) throw new Error('DXOS_APP_GATEWAY_SECRET is not set')
  if (Boolean(authorization) === Boolean(htxCode)) throw new Error('callCore needs exactly one of authorization (user mode) or htxCode (app mode)')
  const headers = { 'X-Dxos-App-Gateway': secret } // the app's own key: the gateway tells the core which app this is
  if (authorization) headers.Authorization = authorization
  else headers['X-Dxos-Htx'] = htxCode
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const base = (process.env.DXOS_CORE_INTERNAL_URL || 'http://apisix:9081').replace(/\/$/, '')
  const res = await fetch(base + CORE_PATH + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error', // never send the key to wherever a redirect points
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    // a body that is not JSON is reported as null
  }
  return { status: res.status, ok: res.ok, data }
}

module.exports = { callCore }
