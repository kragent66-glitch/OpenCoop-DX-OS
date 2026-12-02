// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { CareGroundingSource } from '@/application/care/grounding'
import { certificateStatus } from '@/domain/certificate/status'
import { localDay } from '@/domain/shared/local-day'
import { readTeaShopCatalog } from '@/infrastructure/apps/tea-shop-catalog'
import { prisma } from '@/infrastructure/db/prisma.client'

/** Public data of one cooperative for the care grounding; every query is scoped by `htx_code`. */
export class PrismaCareGroundingSource implements CareGroundingSource {
  async profile(htxCode: string) {
    const p = await prisma.htxProfile.findUnique({ where: { htx_code: htxCode }, select: { name: true, address: true, contact_phone: true, contact_email: true } })
    return p ? { name: p.name, address: p.address, phone: p.contact_phone, email: p.contact_email } : null
  }

  async lots(htxCode: string, limit: number) {
    const rows = await prisma.lot.findMany({
      where: { htx_profile: { htx_code: htxCode }, status: { in: ['READY', 'QR_EXPORTED'] } },
      select: { lot_code: true, commodity: true, status: true },
      orderBy: { created_at: 'desc' },
      take: limit,
    })
    return rows.map((r) => ({ code: r.lot_code, commodity: r.commodity, status: r.status }))
  }

  async certificates(htxCode: string, today: string) {
    const rows = await prisma.htxCertificate.findMany({
      where: { htx_profile: { htx_code: htxCode }, revoked_at: null },
      select: { kind: true, number: true, issuer: true, expires_on: true, revoked_at: true },
      orderBy: { expires_on: 'desc' },
    })
    return rows
      .map((r) => ({ ...r, expires_on: localDay(r.expires_on) }))
      .filter((r) => certificateStatus(r, today) === 'VALID')
      .map((r) => ({ kind: r.kind, number: r.number, issuer: r.issuer, expires_on: r.expires_on }))
  }

  catalog(htxCode: string) {
    return readTeaShopCatalog(htxCode)
  }
}
