// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { hasPack } from '@/domain/packs/packs'

/** True for a cooperative with `tea-core`, and also when its packs are not known (undefined): that reads as a tea cooperative, as before packs existed. */
export function isTeaOrUnknown(packs: readonly string[] | undefined | null): boolean {
  return packs == null || hasPack(packs, 'tea-core')
}
