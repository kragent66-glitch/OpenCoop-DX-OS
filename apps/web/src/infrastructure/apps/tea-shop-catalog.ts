// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { teaShopCatalogSchema, type TeaShopCatalog } from '@/domain/care/grounding'
import { PrismaInstalledAppRepository } from '@/infrastructure/db/repositories/prisma-installed-app-repository'
import { logger } from '@/lib/logger'

const APP_ID = 'tea-shop'
const TIMEOUT_MS = 5_000
const MAX_BYTES = 256 * 1024
const CACHE_MS = 60_000
const cache = new Map<string, { at: number; value: TeaShopCatalog | null }>()
const HTX_CODE = /^[A-Za-z0-9_-]{1,20}$/

/**
 * The public catalog of the cooperative's tea shop, read through the gateway like the app proxy does for a public route.
 * Capped at 256 KB, cached 60 s per cooperative. Null when the app is not enabled for the cooperative, is not installed, or answers anything but the documented JSON.
 */
export async function readTeaShopCatalog(htxCode: string): Promise<TeaShopCatalog | null> {
  if (!HTX_CODE.test(htxCode) || !process.env.CORE_GATEWAY_URL) return null
  const hit = cache.get(htxCode)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value
  const value = await fetchCatalog(htxCode)
  cache.set(htxCode, { at: Date.now(), value })
  return value
}

/** The body as text, or null when it is over `max` bytes: refused by `content-length`, and the stream is cancelled the moment it passes the cap. */
export async function readCapped(res: Response, max: number): Promise<string | null> {
  if (Number(res.headers.get('content-length') ?? 0) > max) {
    await res.body?.cancel()
    return null
  }
  if (!res.body) return null
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > max) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function fetchCatalog(htxCode: string): Promise<TeaShopCatalog | null> {
  try {
    if (!(await new PrismaInstalledAppRepository().isEnabledFor(APP_ID, htxCode))) return null
    const res = await fetch(`${process.env.CORE_GATEWAY_URL}/apps/${APP_ID}/public/${encodeURIComponent(htxCode)}/catalog.json`, {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) return null
    const body = await readCapped(res, MAX_BYTES)
    if (body === null) return null
    const parsed = teaShopCatalogSchema.safeParse(JSON.parse(body))
    return parsed.success ? parsed.data : null
  } catch (err) {
    logger.info('Care: tea-shop catalog not readable', { err })
    return null
  }
}
