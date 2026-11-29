// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { createHash, timingSafeEqual } from 'node:crypto'
import { ForbiddenError, UnauthorizedError } from '@/domain/errors'

function constantTimeEquals(a: string, b: string): boolean {
  const digestA = createHash('sha256').update(a, 'utf8').digest()
  const digestB = createHash('sha256').update(b, 'utf8').digest()
  return timingSafeEqual(digestA, digestB)
}

/** Enforces the APISIX internal gateway boundary (`X-Dxos-Gateway`); throws when the header is missing or wrong. */
export function requireGateway(req: Request): void {
  const expectedSecret = process.env.DXOS_INTERNAL_GATEWAY_SECRET
  const providedSecret = req.headers.get('x-dxos-gateway')
  if (!expectedSecret || providedSecret === null || !constantTimeEquals(providedSecret, expectedSecret)) {
    throw new ForbiddenError('INTERNAL_GATEWAY_REQUIRED')
  }
}

/**
 * Enforces the APISIX internal gateway boundary (`X-Dxos-Gateway`) and returns the bearer token
 * the caller must verify for its own client kind.
 */
export function requireGatewayBearer(req: Request): string {
  requireGateway(req)
  const authHeader = req.headers.get('authorization') ?? ''
  const match = authHeader.match(/^Bearer\s+(\S+)$/i)
  if (!match) {
    throw new UnauthorizedError('Missing bearer token')
  }
  return match[1]
}
