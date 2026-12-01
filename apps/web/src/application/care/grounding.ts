// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { CareCertificate, CareGrounding, CareLot, TeaShopCatalog } from '@/domain/care/grounding'
import { logger } from '@/lib/logger'

export interface CareGroundingSource {
  profile(htxCode: string): Promise<{ name: string; address: string | null; phone: string | null; email: string | null } | null>
  /** `READY` or `QR_EXPORTED` lots, newest first. */
  lots(htxCode: string, limit: number): Promise<{ code: string; commodity: string }[]>
  /** Certificates that are valid today (not revoked, not expired). */
  certificates(htxCode: string, today: string): Promise<CareCertificate[]>
  /** The tea-shop catalog, or null when the app is absent, not enabled for the cooperative, or unreadable. */
  catalog(htxCode: string): Promise<TeaShopCatalog | null>
}

const LOT_LIMIT = 20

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
    const careLots: CareLot[] = lots.map((l) => ({ code: l.code, commodity: l.commodity, url: `${this.origin}/q/${encodeURIComponent(l.code)}` }))
    return {
      htx_name: profile?.name ?? '',
      contact: { address: profile?.address ?? null, phone: profile?.phone ?? null, email: profile?.email ?? null },
      shop_url: this.absolute(catalog?.shop_url ?? null),
      products: (catalog?.products ?? []).map((p) => ({ ...p, url: p.url ?? null })),
      lots: careLots,
      certificates,
    }
  }

  /** The tea-shop answers with a path (it does not know the public address); a chat link must be absolute. */
  private absolute(url: string | null): string | null {
    return url && url.startsWith('/') && this.origin ? `${this.origin}${url}` : url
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
