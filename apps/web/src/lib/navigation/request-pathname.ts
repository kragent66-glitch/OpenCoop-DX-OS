// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { headers } from 'next/headers'
import { PATHNAME_HEADER } from '@/domain/packs/pack-paths'

/** The path of the request being served, set by the middleware; null outside a request (a unit test calling a handler directly). */
export function requestPathname(): string | null {
  try {
    return headers().get(PATHNAME_HEADER)
  } catch {
    return null
  }
}
