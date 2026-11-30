// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

/** `pending`: no scan result yet; `clean`: the scanner found nothing; `quarantined`: anything else (infected, unscannable). */
export type AppFileScanStatus = 'pending' | 'clean' | 'quarantined'

/** The private bucket the scanner polls. The core builds every key; the store never decides which key is allowed. */
export interface AppFileStore {
  createUploadUrl(key: string, expiresInSeconds: number): Promise<string>
  scanStatus(key: string): Promise<AppFileScanStatus>
  createDownloadUrl(key: string): Promise<string>
}
