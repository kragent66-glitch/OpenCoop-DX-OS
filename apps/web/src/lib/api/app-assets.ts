// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ForbiddenError, ValidationError } from '@/domain/errors'
import { ASSET_CODE_RE, KIND_RE, type AppAssetKind, type AppAssetRepository } from '@/domain/apps/ports/AppAssetRepository'

/** Checks the shape of {kind} and {code} from the path, then that the calling app declared the kind (403 KIND_NOT_OWNED). */
export async function requireOwnedKind(repo: AppAssetRepository, appId: string, kind: string, code?: string): Promise<AppAssetKind> {
  if (!KIND_RE.test(kind)) throw new ValidationError("Invalid field 'kind'")
  if (code !== undefined && !ASSET_CODE_RE.test(code)) throw new ValidationError("Invalid field 'code'")
  const owned = await repo.findOwnedKind(appId, kind)
  if (!owned) throw new ForbiddenError('The kind does not belong to this app', 'KIND_NOT_OWNED')
  return owned
}
