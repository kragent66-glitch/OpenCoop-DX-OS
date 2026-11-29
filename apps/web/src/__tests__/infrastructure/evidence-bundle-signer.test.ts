/** @jest-environment node */
// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { generateKeyPairSync } from 'node:crypto'
import { canonicalJson, evidencePublicKeyPem, signEvidenceBundle, verifyEvidenceBundle, type EvidencePayload } from '@/infrastructure/crypto/evidence-bundle-signer'
import type { LotTraceData } from '@/domain/entities/lot-trace-data'

const trace = {
  lot_code: 'TC-CHE-A3-001', commodity: 'Chè', quality_grade: null, status: 'READY', packaging_date: new Date('2026-11-20T00:00:00Z'),
  packaging_spec: null, total_weight_kg: 20, qr_image_url: null, created_at: new Date('2026-11-21T00:00:00Z'), is_harvest_safe: true,
  latest_safe_harvest_date: null, parcels: [], journal_summaries: [], certificate_keys: [], htx_name: 'HTX Tân Cương',
} as LotTraceData
const input: EvidencePayload = { schema: 'opentea.evidence.v1', generated_at: '2026-11-29T01:00:00.000Z', htx_code: 'TC', lot_code: 'TC-CHE-A3-001', audit_chain_head: { seq: 42, hash: 'ab'.repeat(32) }, trace }

const env = process.env as Record<string, string | undefined>
const saved = { ...env }
afterEach(() => { for (const k of ['NODE_ENV', 'DXOS_EVIDENCE_SIGNING_KEY']) { if (saved[k] === undefined) delete env[k]; else env[k] = saved[k] } })

describe('evidence bundle signer', () => {
  it('signs canonical JSON with Ed25519 and rejects any mutation of the trace or the chain head', () => {
    const signed = signEvidenceBundle(input)
    expect(verifyEvidenceBundle(signed)).toBe(true)
    expect(verifyEvidenceBundle({ ...signed, trace: { ...signed.trace, total_weight_kg: 999 } })).toBe(false)
    expect(verifyEvidenceBundle({ ...signed, audit_chain_head: { seq: 43, hash: signed.audit_chain_head!.hash } })).toBe(false)
    expect(verifyEvidenceBundle({ ...signed, signature_ed25519: Buffer.alloc(64).toString('base64') })).toBe(false)
  })

  it('verifies after a JSON round trip, which is what a downloaded file is', () => {
    const roundTrip = JSON.parse(JSON.stringify(signEvidenceBundle(input)))
    expect(verifyEvidenceBundle(roundTrip)).toBe(true)
  })

  it('sorts keys at every level', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: undefined }], c: new Date('2026-01-01T00:00:00Z') } })).toBe('{"a":{"c":"2026-01-01T00:00:00.000Z","d":[3,{"z":1}]},"b":1}')
  })

  it('uses the configured PKCS#8 key, so the same key signs across processes', () => {
    const { privateKey } = generateKeyPairSync('ed25519')
    env.DXOS_EVIDENCE_SIGNING_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const a = signEvidenceBundle(input)
    expect(a.signature_ed25519).toBe(signEvidenceBundle(input).signature_ed25519) // Ed25519 is deterministic
    expect(evidencePublicKeyPem()).toBe(a.public_key_spki_pem)
  })

  it('fails closed in production without a key', () => {
    env.NODE_ENV = 'production'
    delete env.DXOS_EVIDENCE_SIGNING_KEY
    expect(evidencePublicKeyPem()).toBeNull()
    expect(() => signEvidenceBundle(input)).toThrow('Chưa cấu hình khoá ký bằng chứng')
  })
})
