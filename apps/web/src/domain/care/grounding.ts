// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { z } from 'zod'

/** The public facts agent A13 may state, built by the web when a customer message is queued. Snake case: it is stored as JSON and shown to the LLM as is. */
export interface CareGrounding {
  htx_name: string
  contact: { address: string | null; phone: string | null; email: string | null }
  /** The order page of the cooperative's shop, or null without a shop. */
  shop_url: string | null
  /** The cooperative's own page; absent in requests queued before it existed. */
  htx_url?: string | null
  products: CareProduct[]
  lots: CareLot[]
  certificates: CareCertificate[]
}

export interface CareProduct {
  /** Stable product id in the shop catalog; the code the AI cites. */
  code: string
  name: string
  pack: string
  price_vnd: number
  /** Whether it can be ordered; never the exact stock. */
  in_stock: boolean
  url: string | null
}

export interface CareLot {
  code: string
  commodity: string
  /** The public trace page `/q/<code>`, only for a `QR_EXPORTED` lot (the page answers not found otherwise); null for a lot that is only in stock. */
  url: string | null
}

export interface CareCertificate {
  kind: string
  number: string
  issuer: string
  expires_on: string
}

/**
 * The JSON of the tea-shop route `GET /public/{htx}/catalog.json` (Task 2 serves it): public data only, the same the public page shows.
 * Reading it degrades to "no catalog" when the app is absent, disabled for the cooperative, or answers anything else.
 */
export const teaShopCatalogSchema = z.object({
  shop_url: z.string().max(300).nullable().optional(),
  products: z
    .array(
      z.object({
        code: z.string().min(1).max(80),
        name: z.string().max(120),
        pack: z.string().max(60),
        price_vnd: z.number().int().min(0),
        in_stock: z.boolean(),
        url: z.string().max(300).nullable().optional(),
      })
    )
    .max(100),
})
export type TeaShopCatalog = z.infer<typeof teaShopCatalogSchema>
