/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { EventEmitter } from 'events'
import { MinioDocumentAdapter } from '@/infrastructure/storage/minio-document.adapter'

// A bucket holding only the marker the "Thư mục mới" button uploads, listed the way S3 does with a delimiter.
const keys = ['para/TC/Projects/Docs/.folder', 'para/TC/Projects/report.pdf']
jest.mock('minio', () => ({
  Client: jest.fn(() => ({
    bucketExists: jest.fn().mockResolvedValue(true),
    listObjectsV2: (_bucket: string, prefix: string) => {
      const stream = new EventEmitter()
      setImmediate(() => {
        const seen = new Set<string>()
        for (const name of keys.filter(k => k.startsWith(prefix))) {
          const slash = name.indexOf('/', prefix.length)
          if (slash === -1) stream.emit('data', { name, size: 0, lastModified: new Date() })
          else if (!seen.has(name.slice(0, slash + 1))) { seen.add(name.slice(0, slash + 1)); stream.emit('data', { prefix: name.slice(0, slash + 1) }) }
        }
        stream.emit('end')
      })
      return stream
    },
  })),
}))

test('an empty folder lists as a folder in its parent', async () => {
  const items = await new MinioDocumentAdapter().listDocuments('para/TC/Projects/')
  expect(items.map(i => [i.name, i.isDir])).toEqual([['Docs', true], ['report.pdf', false]])
})

test('the folder marker is not listed as a file inside the folder', async () => {
  expect(await new MinioDocumentAdapter().listDocuments('para/TC/Projects/Docs/')).toEqual([])
})
