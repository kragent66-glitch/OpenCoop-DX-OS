// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { CareCertificate, CareGrounding, CareLot, TeaShopCatalog } from '@/domain/care/grounding'
import { logger } from '@/lib/logger'

export interface CareGroundingSource {
  profile(htxCode: string): Promise<{ name: string; address: string | null; phone: string | null; email: string | null } | null>
  /** `READY` or `QR_EXPORTED` lots, newest first. Only a `QR_EXPORTED` lot has a public trace page, so only it gets a link. */
  lots(htxCode: string, limit: number): Promise<{ code: string; commodity: string; status: string }[]>
  /** Certificates that are valid today (not revoked, not expired). */
  certificates(htxCode: string, today: string): Promise<CareCertificate[]>
  /** The tea-shop catalog, or null when the app is absent, not enabled for the cooperative, or unreadable. */
  catalog(htxCode: string): Promise<TeaShopCatalog | null>
}

const LOT_LIMIT = 20

/**
 * A plugin-supplied link is kept only as http(s) to the platform's own origin under the app gateway path (`/apps/...`); relative paths are
 * resolved against the origin. Anything else (another host, javascript:, a data URL) is dropped, so staff-edited data cannot plant a link.
 */
export function safePluginUrl(raw: string | null | undefined, origin: string): string | null {
  if (!raw || raw.length > 300) return null
  try {
    const base = origin || 'http://relative.invalid'
    const url = new URL(raw, base)
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin !== new URL(base).origin) return null
    if (!url.pathname.startsWith('/apps/')) return null
    return origin ? url.toString() : `${url.pathname}${url.search}`
  } catch {
    return null
  }
}

/** Builds the grounding of spec 2.2 from public data of one cooperative; each source degrades to nothing instead of failing the chat. */
export class CareGroundingBuilder {
  constructor(
    private readonly source: CareGroundingSource,
    /** Public origin of the web app, for absolute trace links in chat. */
    private readonly origin: string,
    private readonly today: () => string
  ) {}

  async build(htxCode: string): Promise<CareGrounding> {
    const [profile, lots, certificates, catalog] = await Promise.all([
      this.soft('profile', () => this.source.profile(htxCode), null),
      this.soft('lots', () => this.source.lots(htxCode, LOT_LIMIT), []),
      this.soft('certificates', () => this.source.certificates(htxCode, this.today()), []),
      this.soft('catalog', () => this.source.catalog(htxCode), null),
    ])
    const careLots: CareLot[] = lots.map((l) => ({ code: l.code, commodity: l.commodity, url: l.status === 'QR_EXPORTED' ? `${this.origin}/q/${encodeURIComponent(l.code)}` : null }))
    return {
      htx_name: profile?.name ?? '',
      contact: { address: profile?.address ?? null, phone: profile?.phone ?? null, email: profile?.email ?? null },
      shop_url: safePluginUrl(catalog?.shop_url, this.origin),
      htx_url: this.origin ? `${this.origin}/htx/${encodeURIComponent(htxCode)}` : null,
      products: (catalog?.products ?? []).map((p) => ({ ...p, url: safePluginUrl(p.url, this.origin) })),
      lots: careLots,
      certificates,
    }
  }

  private async soft<T>(what: string, run: () => Promise<T>, fallback: T): Promise<T> {
    try {
      return await run()
    } catch (err) {
      logger.error(`Care grounding: ${what} unavailable`, { err })
      return fallback
    }
  }
}
