// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { prisma } from '@/infrastructure/db/prisma.client'
import { HouseholdPort, HouseholdSummary, CreateHouseholdData, UpdateHouseholdData } from '@/domain/farm/ports/HouseholdPort'
import { ConflictError, NotFoundError } from '@/domain/errors'

export class PrismaHouseholdRepository implements HouseholdPort {
  async findAll(htxProfileId: string): Promise<HouseholdSummary[]> {
    const households = await prisma.household.findMany({
      where: { htx_profile_id: htxProfileId },
      include: {
        parcels: { select: { area_ha: true } },
      },
      orderBy: { created_at: 'desc' },
    })

    return households.map(h => ({
      id: h.id,
      household_code: h.phone, // phone used as unique identifier in current schema
      name: h.name,
      phone: h.phone,
      address: h.address,
      parcel_count: h.parcels.length,
      total_area_ha: h.parcels.reduce((sum, p) => sum + p.area_ha, 0),
      keycloak_user_id: h.keycloak_user_id,
    }))
  }

  async findById(id: string): Promise<HouseholdSummary | null> {
    const h = await prisma.household.findUnique({
      where: { id },
      include: {
        parcels: { select: { area_ha: true } },
      },
    })
    if (!h) return null

    return {
      id: h.id,
      household_code: h.phone,
      name: h.name,
      phone: h.phone,
      address: h.address,
      parcel_count: h.parcels.length,
      total_area_ha: h.parcels.reduce((sum, p) => sum + p.area_ha, 0),
      keycloak_user_id: h.keycloak_user_id,
    }
  }

  async findByKeycloakUserId(userId: string): Promise<HouseholdSummary | null> {
    const h = await prisma.household.findFirst({
      where: { keycloak_user_id: userId },
      include: {
        parcels: { select: { area_ha: true } },
      },
    })
    if (!h) return null

    return {
      id: h.id,
      household_code: h.phone,
      name: h.name,
      phone: h.phone,
      address: h.address,
      parcel_count: h.parcels.length,
      total_area_ha: h.parcels.reduce((sum, p) => sum + p.area_ha, 0),
      keycloak_user_id: h.keycloak_user_id,
    }
  }

  async create(data: CreateHouseholdData): Promise<HouseholdSummary> {
    const h = await prisma.household.create({
      data: {
        name: data.owner_name,
        phone: data.phone,
        address: data.address ?? null,
        htx_profile_id: data.htx_profile_id,
      },
      include: {
        parcels: { select: { area_ha: true } },
      },
    })

    return {
      id: h.id,
      household_code: h.phone,
      name: h.name,
      phone: h.phone,
      address: h.address,
      parcel_count: h.parcels.length,
      total_area_ha: 0,
      keycloak_user_id: h.keycloak_user_id,
    }
  }
  async update(id: string, data: UpdateHouseholdData): Promise<HouseholdSummary> {
    const values = { name: data.owner_name, phone: data.phone, address: data.address === '' ? null : data.address }
    if (data.phone === undefined) {
      await prisma.household.update({ where: { id }, data: values })
    } else {
      // One guarded statement: a linked household keeps its phone unless the phone is unchanged, so a link made after the caller's read cannot be overwritten.
      const { count } = await prisma.household.updateMany({
        where: { id, OR: [{ keycloak_user_id: null }, { phone: data.phone }] },
        data: values,
      })
      if (count === 0) {
        throw new ConflictError('HOUSEHOLD_PHONE_LOCKED', 'Hộ này đã nối tài khoản; số điện thoại là khoá nối nên không đổi được')
      }
    }
    const h = await prisma.household.findUnique({
      where: { id },
      include: {
        parcels: { select: { area_ha: true } },
      },
    })
    if (!h) throw new NotFoundError('Không tìm thấy nông hộ')

    return {
      id: h.id,
      household_code: h.phone,
      name: h.name,
      phone: h.phone,
      address: h.address,
      parcel_count: h.parcels.length,
      total_area_ha: h.parcels.reduce((sum, p) => sum + p.area_ha, 0),
      keycloak_user_id: h.keycloak_user_id,
    }
  }
  async isPhoneTaken(phone: string, htxProfileId: string): Promise<boolean> {
    const h = await prisma.household.findUnique({
      where: { phone },
      select: { htx_profile_id: true, keycloak_user_id: true },
    })
    return h != null && (h.htx_profile_id !== htxProfileId || h.keycloak_user_id !== null)
  }

  async findOrphanedByPhone(phone: string, htxProfileId: string): Promise<HouseholdSummary | null> {
    const h = await prisma.household.findFirst({
      where: {
        phone: phone,
        keycloak_user_id: null,
        htx_profile_id: htxProfileId,
      },
      include: {
        parcels: { select: { area_ha: true } },
      },
    })
    if (!h) return null

    return {
      id: h.id,
      household_code: h.phone,
      name: h.name,
      phone: h.phone,
      address: h.address,
      parcel_count: h.parcels.length,
      total_area_ha: h.parcels.reduce((sum, p) => sum + p.area_ha, 0),
      keycloak_user_id: h.keycloak_user_id,
    }
  }

  async linkToKeycloak(id: string, keycloakUserId: string): Promise<void> {
    await prisma.household.update({
      where: { id },
      data: { keycloak_user_id: keycloakUserId },
    })
  }

  async unlinkFromKeycloak(keycloakUserId: string): Promise<void> {
    await prisma.household.updateMany({
      where: { keycloak_user_id: keycloakUserId },
      data: { keycloak_user_id: null },
    })
  }
}
