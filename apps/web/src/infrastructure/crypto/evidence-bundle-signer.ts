// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto'
import type { LotTraceData } from '@/domain/entities/lot-trace-data'

export interface EvidencePayload {
  schema: 'opentea.evidence.v1'
  generated_at: string
  htx_code: string
  lot_code: string
  audit_chain_head: { seq: number; hash: string } | null
  trace: LotTraceData
}

export interface SignedLotEvidenceBundle extends EvidencePayload {
  payload_sha256: string
  /** Base64 Ed25519 signature over the canonical JSON of the payload fields above. */
  signature_ed25519: string
  public_key_spki_pem: string
}

/** Production without DXOS_EVIDENCE_SIGNING_KEY: a key that dies with the process would make every bundle unverifiable. */
export class EvidenceKeyNotConfiguredError extends Error {
  constructor() {
    super('Chưa cấu hình khoá ký bằng chứng')
    this.name = 'EvidenceKeyNotConfiguredError'
  }
}

let devKey: KeyObject | null = null

function privateKey(): KeyObject {
  const pem = process.env.DXOS_EVIDENCE_SIGNING_KEY?.replace(/\\n/g, '\n').trim()
  if (pem) return createPrivateKey(pem)
  if (process.env.NODE_ENV === 'production') throw new EvidenceKeyNotConfiguredError()
  if (!devKey) {
    devKey = generateKeyPairSync('ed25519').privateKey
    console.warn('DXOS_EVIDENCE_SIGNING_KEY is not set: using an in-memory key for this process only (not allowed in production).')
  }
  return devKey
}

const publicPem = (key: KeyObject) => createPublicKey(key).export({ type: 'spki', format: 'pem' }).toString()

/** The public half of the signing key, or null in production without a key. */
export function evidencePublicKeyPem(): string | null {
  try {
    return publicPem(privateKey())
  } catch (err) {
    if (err instanceof EvidenceKeyNotConfiguredError) return null
    throw err
  }
}

/** JSON with keys sorted at every level, no whitespace. Dates become ISO strings and undefined is dropped, like JSON.stringify. */
export function canonicalJson(value: unknown): string {
  const v = value instanceof Date ? value.toISOString() : value
  if (Array.isArray(v)) return `[${v.map(x => (x === undefined ? 'null' : canonicalJson(x))).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o).sort().filter(k => o[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

function payloadOf(bundle: EvidencePayload): EvidencePayload {
  const { schema, generated_at, htx_code, lot_code, audit_chain_head, trace } = bundle
  return { schema, generated_at, htx_code, lot_code, audit_chain_head, trace }
}

export function signEvidenceBundle(payload: EvidencePayload): SignedLotEvidenceBundle {
  const key = privateKey()
  const bytes = Buffer.from(canonicalJson(payloadOf(payload)))
  return {
    ...payloadOf(payload),
    payload_sha256: createHash('sha256').update(bytes).digest('hex'),
    signature_ed25519: sign(null, bytes, key).toString('base64'),
    public_key_spki_pem: publicPem(key),
  }
}

/** Checks the hash and the signature against the key inside the bundle; compare that key with /api/public/verify-key. */
export function verifyEvidenceBundle(bundle: SignedLotEvidenceBundle): boolean {
  try {
    const bytes = Buffer.from(canonicalJson(payloadOf(bundle)))
    if (createHash('sha256').update(bytes).digest('hex') !== bundle.payload_sha256) return false
    return verify(null, bytes, createPublicKey(bundle.public_key_spki_pem), Buffer.from(bundle.signature_ed25519, 'base64'))
  } catch {
    return false
  }
}
