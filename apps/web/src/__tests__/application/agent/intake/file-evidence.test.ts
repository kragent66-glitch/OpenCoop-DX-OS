/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { createHash } from 'crypto'
import { PolicyCheckUnavailableError } from '@/domain/errors'
import { canonicalJson, sha256Hex } from '@/domain/agent/evidence'
import { EVIDENCE_LOADERS, intakeFileEvidence, isEvidenceStale } from '@/application/agent/actions/journal-evidence'

const get = jest.fn()
jest.mock('@/infrastructure/storage/telegram-photo-store', () => ({ TelegramPhotoStore: jest.fn().mockImplementation(() => ({ get })) }))

const KEY = 'intake/ST/11111111-1111-1111-1111-111111111111.jpg'
const BYTES = Buffer.from('jpeg bytes')
const HEX = createHash('sha256').update(BYTES).digest('hex')

describe('the file evidence loader', () => {
  beforeEach(() => get.mockReset())

  it('describes the object by the hash of its bytes, its type and its size', async () => {
    get.mockResolvedValue(BYTES)
    await expect(EVIDENCE_LOADERS.file('ST', KEY)).resolves.toEqual({ sha256: HEX, content_type: 'image/jpeg', size_bytes: BYTES.length })
  })

  it('is empty for a key of another cooperative, without reading storage', async () => {
    await expect(EVIDENCE_LOADERS.file('ST', 'intake/LB/11111111-1111-1111-1111-111111111111.jpg')).resolves.toBeNull()
    await expect(EVIDENCE_LOADERS.file('LB', KEY)).resolves.toBeNull()
    await expect(EVIDENCE_LOADERS.file('ST', 'para/ST/Areas/a.jpg')).resolves.toBeNull()
    expect(get).not.toHaveBeenCalled()
  })

  it('is empty when the object is gone (deleted or moved to quarantine)', async () => {
    get.mockRejectedValue(Object.assign(new Error('missing'), { code: 'NoSuchKey' }))
    await expect(EVIDENCE_LOADERS.file('ST', KEY)).resolves.toBeNull()
  })

  it('does not hide a storage outage as a missing file: it is "could not check" (503, try again)', async () => {
    get.mockRejectedValue(new Error('connection refused'))
    await expect(EVIDENCE_LOADERS.file('ST', KEY)).rejects.toBeInstanceOf(PolicyCheckUnavailableError)
  })
})

describe('intakeFileEvidence', () => {
  it('builds the row the loader reproduces, so the proposal is not stale', async () => {
    const row = intakeFileEvidence(KEY, BYTES)
    expect(row).toEqual({
      table: 'file',
      id: KEY,
      values: { sha256: HEX, content_type: 'image/jpeg', size_bytes: BYTES.length },
      sha256: sha256Hex(canonicalJson({ sha256: HEX, content_type: 'image/jpeg', size_bytes: BYTES.length })),
    })
    get.mockResolvedValue(BYTES)
    await expect(isEvidenceStale({ rows: [row], sha256: 'x' }, 'ST')).resolves.toBe(false)
    get.mockResolvedValue(Buffer.from('other bytes'))
    await expect(isEvidenceStale({ rows: [row], sha256: 'x' }, 'ST')).resolves.toBe(true)
    await expect(isEvidenceStale({ rows: [row], sha256: 'x' }, 'LB')).resolves.toBe(true)
  })
})
