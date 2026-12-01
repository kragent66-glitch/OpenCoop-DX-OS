// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { teaShopCatalogSchema, type TeaShopCatalog } from '@/domain/care/grounding'
import { PrismaInstalledAppRepository } from '@/infrastructure/db/repositories/prisma-installed-app-repository'
import { logger } from '@/lib/logger'

const APP_ID = 'tea-shop'
const TIMEOUT_MS = 5_000
const HTX_CODE = /^[A-Za-z0-9_-]{1,20}$/

/**
 * The public catalog of the cooperative's tea shop, read through the gateway like the app proxy does for a public route.
 * Null when the app is not enabled for the cooperative, is not installed, or answers anything but the documented JSON.
 */
export async function readTeaShopCatalog(htxCode: string): Promise<TeaShopCatalog | null> {
  if (!HTX_CODE.test(htxCode) || !process.env.CORE_GATEWAY_URL) return null
  try {
    if (!(await new PrismaInstalledAppRepository().isEnabledFor(APP_ID, htxCode))) return null
    const res = await fetch(`${process.env.CORE_GATEWAY_URL}/apps/${APP_ID}/public/${encodeURIComponent(htxCode)}/catalog.json`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) return null
    const parsed = teaShopCatalogSchema.safeParse(await res.json())
    return parsed.success ? parsed.data : null
  } catch (err) {
    logger.info('Care: tea-shop catalog not readable', { err })
    return null
  }
}
