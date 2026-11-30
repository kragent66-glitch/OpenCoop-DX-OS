// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { PACK_IDS, hasPack, isPackId } from '@/domain/packs/packs'

describe('pack catalogue', () => {
  test('phase 1 has exactly the tea-core pack', () => {
    expect(PACK_IDS).toEqual(['tea-core'])
  })

  test('isPackId accepts a catalogue pack', () => {
    expect(isPackId('tea-core')).toBe(true)
  })

  test('isPackId rejects a pack that is not in the catalogue', () => {
    expect(isPackId('shrimp')).toBe(false)
  })

  test('isPackId rejects a value that is not a string', () => {
    expect(isPackId(undefined)).toBe(false)
    expect(isPackId(7)).toBe(false)
  })

  test('hasPack is false for a cooperative without packs', () => {
    expect(hasPack([], 'tea-core')).toBe(false)
  })

  test('hasPack is true when the pack is listed', () => {
    expect(hasPack(['tea-core'], 'tea-core')).toBe(true)
  })
})
