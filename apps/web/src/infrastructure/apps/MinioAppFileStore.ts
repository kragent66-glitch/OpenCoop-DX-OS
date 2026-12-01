// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { AppFileContent, AppFileScanStatus, AppFileStore } from '@/domain/apps/ports/AppFileStore'
import { prisma } from '@/infrastructure/db/prisma.client'
import { MinioDocumentAdapter } from '@/infrastructure/storage/minio-document.adapter'

const BUCKET = 'agrimarket-private' // the bucket MinioDocumentAdapter writes to and dxos-scanner polls

/**
 * dxos-scanner writes audit.file_scans.status 'clean', 'infected' or 'unscannable' and moves the latter two to the
 * quarantine bucket. A replaced object gets a new row (new etag).
 */
export class MinioAppFileStore implements AppFileStore {
  constructor(private readonly documents = new MinioDocumentAdapter()) {}

  async createUploadUrl(key: string, expiresInSeconds: number): Promise<string> {
    return (await this.documents.generateUploadUrl(key, expiresInSeconds)).url
  }

  /**
   * Like the scanner, a clean verdict counts only for the etag the object has now and an unchanged LastModified, so
   * bytes put after the scan (the upload URL lives 300 s) are `pending` until scanned. A quarantined object is gone
   * from the bucket: no object plus a non-clean newest row is `quarantined`; no object and no row is `pending`.
   */
  async scanStatus(key: string): Promise<AppFileScanStatus> {
    return this.verdict(key, await this.documents.statDocument(key))
  }

  private async verdict(key: string, object: { etag: string; lastModified: Date } | null): Promise<AppFileScanStatus> {
    if (object === null) {
      const newest = await prisma.$queryRaw<{ status: string | null }[]>`
        SELECT status FROM audit.file_scans WHERE bucket = ${BUCKET} AND key = ${key}
        ORDER BY scanned_at DESC LIMIT 1`
      return newest.length > 0 && newest[0].status !== 'clean' ? 'quarantined' : 'pending'
    }
    const rows = await prisma.$queryRaw<{ status: string | null; uploaded_at: Date | null }[]>`
      SELECT status, uploaded_at FROM audit.file_scans WHERE bucket = ${BUCKET} AND key = ${key} AND etag = ${object.etag}`
    if (rows.length === 0) return 'pending'
    if (rows[0].status !== 'clean') return 'quarantined'
    return rows[0].uploaded_at?.getTime() === object.lastModified.getTime() ? 'clean' : 'pending'
  }

  createDownloadUrl(key: string): Promise<string> {
    return this.documents.generateDownloadUrl(key, true)
  }

  async exists(key: string): Promise<boolean> {
    return (await this.documents.statDocument(key)) !== null
  }

  putContent(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    return this.documents.uploadDocument(key, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), contentType)
  }

  /**
   * The verdict is taken for the etag stat sees, and the etag is read again after the download: bytes put through a
   * still-live upload URL between the two are never served as the clean file.
   */
  async readCleanContent(key: string, maxBytes: number): Promise<AppFileContent | 'not_clean' | 'too_large'> {
    const before = await this.documents.statDocument(key)
    if (before === null || (await this.verdict(key, before)) !== 'clean') return 'not_clean'
    if (before.size > maxBytes) return 'too_large'
    const bytes = await this.documents.downloadDocument(key)
    const after = await this.documents.statDocument(key)
    if (after === null || after.etag !== before.etag) return 'not_clean'
    return { bytes, contentType: before.contentType }
  }
}
