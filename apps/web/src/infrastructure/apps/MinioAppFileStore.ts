// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { AppFileScanStatus, AppFileStore } from '@/domain/apps/ports/AppFileStore'
import { prisma } from '@/infrastructure/db/prisma.client'
import { MinioDocumentAdapter } from '@/infrastructure/storage/minio-document.adapter'

const BUCKET = 'agrimarket-private' // the bucket MinioDocumentAdapter writes to and dxos-scanner polls

/**
 * dxos-scanner writes audit.file_scans.status 'clean', 'infected' or 'unscannable' and moves the latter two to the
 * quarantine bucket. A replaced object gets a new row (new etag), so the newest scan decides.
 */
export class MinioAppFileStore implements AppFileStore {
  constructor(private readonly documents = new MinioDocumentAdapter()) {}

  async createUploadUrl(key: string, expiresInSeconds: number): Promise<string> {
    return (await this.documents.generateUploadUrl(key, expiresInSeconds)).url
  }

  async scanStatus(key: string): Promise<AppFileScanStatus> {
    const rows = await prisma.$queryRaw<{ status: string | null }[]>`
      SELECT status FROM audit.file_scans WHERE bucket = ${BUCKET} AND key = ${key}
      ORDER BY scanned_at DESC LIMIT 1`
    if (rows.length === 0) return 'pending'
    return rows[0].status === 'clean' ? 'clean' : 'quarantined'
  }

  createDownloadUrl(key: string): Promise<string> {
    return this.documents.generateDownloadUrl(key, true)
  }
}
