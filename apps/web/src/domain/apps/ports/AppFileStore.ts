// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

/** `pending`: no scan result yet; `clean`: the scanner found nothing; `quarantined`: anything else (infected, unscannable). */
export type AppFileScanStatus = 'pending' | 'clean' | 'quarantined'

/** The private bucket the scanner polls. The core builds every key; the store never decides which key is allowed. */
export interface AppFileStore {
  createUploadUrl(key: string, expiresInSeconds: number): Promise<string>
  scanStatus(key: string): Promise<AppFileScanStatus>
  createDownloadUrl(key: string): Promise<string>
  /** True when an object is stored under the key (whatever its scan state). */
  exists(key: string): Promise<boolean>
  /** Writes the bytes under the key; the scanner picks the new object up like one put through an upload URL. */
  putContent(key: string, bytes: Uint8Array, contentType: string): Promise<void>
  /**
   * The bytes and stored type of an object judged clean, read only while it stays the object that was scanned:
   * `not_clean` when it is missing, pending, quarantined or replaced during the read; `too_large` over `maxBytes`.
   */
  readCleanContent(key: string, maxBytes: number): Promise<AppFileContent | 'not_clean' | 'too_large'>
}

export interface AppFileContent {
  bytes: Uint8Array
  contentType: string
}
