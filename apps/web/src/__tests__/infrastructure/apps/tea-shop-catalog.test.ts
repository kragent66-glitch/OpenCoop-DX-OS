// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

/** @jest-environment node */
import { ReadableStream } from 'stream/web'
import { readCapped } from '@/infrastructure/apps/tea-shop-catalog'

const streamOf = (chunks: string[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(new Uint8Array(Buffer.from(c)))
      controller.close()
    },
  })

const response = (chunks: string[], length?: string) =>
  ({ headers: { get: () => length ?? null }, body: streamOf(chunks) }) as unknown as Response

describe('readCapped', () => {
  it('reads a body under the cap', async () => {
    expect(await readCapped(response(['{"a":', '1}']), 100)).toBe('{"a":1}')
  })
  it('refuses a declared length over the cap without reading', async () => {
    expect(await readCapped(response(['x'], '999'), 100)).toBeNull()
  })
  it('stops reading when the stream passes the cap, whatever it declared', async () => {
    expect(await readCapped(response(['x'.repeat(60), 'x'.repeat(60), 'x'.repeat(60)]), 100)).toBeNull()
  })
})
