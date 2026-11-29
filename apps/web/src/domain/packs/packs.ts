// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

/** Industry packs a cooperative can have. Phase 1 has the tea pack only; names match ^[a-z][a-z0-9-]{1,30}$. */
export const PACK_IDS = ['tea-core'] as const
export type PackId = (typeof PACK_IDS)[number]

export function isPackId(value: unknown): value is PackId {
  return typeof value === 'string' && (PACK_IDS as readonly string[]).includes(value)
}

export function hasPack(packs: readonly string[], pack: PackId): boolean {
  return packs.includes(pack)
}
