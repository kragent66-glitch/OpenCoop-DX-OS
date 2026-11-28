// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { NextResponse } from 'next/server'
import { evidencePublicKeyPem } from '@/infrastructure/crypto/evidence-bundle-signer'

export const dynamic = 'force-dynamic'

// Public: the key that signs evidence bundles, so anyone can check a downloaded bundle against it.
export async function GET() {
  const pem = evidencePublicKeyPem()
  if (!pem) return NextResponse.json({ error: { code: 'NOT_FOUND', message: 'Chưa cấu hình khoá ký bằng chứng' } }, { status: 404 })
  return NextResponse.json({ public_key_spki_pem: pem })
}
