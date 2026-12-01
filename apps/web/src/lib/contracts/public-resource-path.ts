// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

export function isPublicResourcePath(pathname: string): boolean {
  try {
    pathname = decodeURIComponent(pathname)
  } catch {
    return false
  }
  // Normalize: strip trailing slash, NFC, lower-case via i flag
  const normalized = pathname.replace(/\/+$/, '')
  if (!normalized || normalized.length > 200) return false
  // /01/<gtin>/10/<lot> is the GS1 Digital Link of a printed tag; the route validates the GTIN.
  return /^\/(?:lot|htx|q)\/[^/]+$/i.test(normalized) || /^\/01\/\d{8,14}\/10\/[^/]+$/.test(normalized)
}

export function isPublicApiPath(pathname: string): boolean {
  try {
    pathname = decodeURIComponent(pathname)
  } catch {
    return false
  }
  const normalized = pathname.split('?')[0].replace(/\/+$/, '')
  if (!normalized || normalized.length > 300) return false
  return /^\/api\/lot\/[^/]+\/certificate$/i.test(normalized) || /^\/api\/register$/i.test(normalized) || /^\/api\/public\/(?:verify-key|zalo\/webhook)$/i.test(normalized)
}

/** Mini-app proxy paths, `/apps/<id>` and below: the route decides public or protected from the manifest. */
export function isMiniAppPath(pathname: string): boolean {
  // The id pattern of the manifest (dxos/v1).
  return /^\/apps\/[a-z][a-z0-9-]{1,30}(?:\/|$)/.test(pathname)
}
