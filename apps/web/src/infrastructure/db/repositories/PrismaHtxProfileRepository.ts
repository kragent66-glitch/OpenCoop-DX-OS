// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import type { PrismaClient } from '@prisma/client'
import type { HtxProfileRepository } from '@/domain/profile/ports/HtxProfileRepository'
import type { HtxProfile } from '@/domain/profile/entities/HtxProfile'
import type { HtxProfileUpdateInput } from '@/lib/validations/htx-profile.schema'
import { NotFoundError } from '@/domain/errors'

export class PrismaHtxProfileRepository implements HtxProfileRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async getProfile(htxCode: string): Promise<HtxProfile | null> {
    const profile = await this.prisma.htxProfile.findUnique({ where: { htx_code: htxCode } })
    if (!profile) return null
    return {
      id: profile.id,
      name: profile.name,
      address: profile.address,
      contact_phone: profile.contact_phone,
      contact_email: profile.contact_email,
      crop_types: profile.crop_types,
      season_label: profile.season_label,
      htx_code: profile.htx_code,
      total_area_ha: Number(profile.total_area_ha),
      enabledPacks: profile.enabled_packs,
    }
  }

  async updateProfile(htxCode: string, data: HtxProfileUpdateInput): Promise<HtxProfile> {
    const existing = await this.prisma.htxProfile.findUnique({
      where: { htx_code: htxCode },
      select: { id: true },
    })

    if (!existing) {
      throw new NotFoundError('HTX Profile not found')
    }

    const updatedProfile = await this.prisma.htxProfile.update({
      where: { id: existing.id },
      data: {
        name: data.name,
        address: data.address,
        contact_phone: data.contact_phone,
        contact_email: data.contact_email,
        crop_types: data.crop_types ?? [],
        season_label: data.season_label,
      },
    })

    return {
      id: updatedProfile.id,
      name: updatedProfile.name,
      address: updatedProfile.address,
      contact_phone: updatedProfile.contact_phone,
      contact_email: updatedProfile.contact_email,
      crop_types: updatedProfile.crop_types,
      season_label: updatedProfile.season_label,
      htx_code: updatedProfile.htx_code,
      total_area_ha: Number(updatedProfile.total_area_ha),
      enabledPacks: updatedProfile.enabled_packs,
    }
  }

  /** `actor` (for example `user:<id>`) is what the audit trigger on htx_profiles records as the author of the change. */
  async setPacks(htxCode: string, packs: string[], actor: string): Promise<string[]> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dxos.actor', ${actor}, true)`
      const { count } = await tx.htxProfile.updateMany({ where: { htx_code: htxCode }, data: { enabled_packs: packs } })
      if (count === 0) throw new NotFoundError('Không tìm thấy HTX')
      return packs
    })
  }
}
