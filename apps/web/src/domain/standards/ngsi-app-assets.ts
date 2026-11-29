// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { AppAssetEntity } from '@/domain/apps/ports/AppAssetRepository'

const RESERVED = new Set(['id', 'type', '@context'])

/** NGSI-LD type of a kind: the declared ngsi_type, else the kind with a capital first letter (sample_tank -> Sample_tank). */
export function ngsiTypeOf(entity: Pick<AppAssetEntity, 'kind' | 'ngsiType'>): string {
  return entity.ngsiType ?? entity.kind.charAt(0).toUpperCase() + entity.kind.slice(1)
}

/**
 * Normalized NGSI-LD entity (spec 4.3): id urn:ngsi-ld:<type>:<htx>:<code>, every attribute and the newest reading of each
 * sensor a Property, readings with observedAt. Attributes called id or type are dropped; a reading wins over an attribute
 * of the same name. No @context: the platform is not a context broker.
 */
export function toNgsiEntity(htxCode: string, entity: AppAssetEntity): Record<string, unknown> {
  const type = ngsiTypeOf(entity)
  const out: Record<string, unknown> = { id: `urn:ngsi-ld:${type}:${htxCode}:${entity.code}`, type }
  if (entity.name !== null) out.name = { type: 'Property', value: entity.name }
  for (const [key, value] of Object.entries(entity.attributes)) {
    if (!RESERVED.has(key)) out[key] = { type: 'Property', value }
  }
  for (const reading of entity.latest) {
    out[reading.sensor] = { type: 'Property', value: reading.value, observedAt: reading.ts.toISOString() }
  }
  return out
}
