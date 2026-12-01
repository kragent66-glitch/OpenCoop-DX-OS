/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { intakeMimeOf, intakePhotoKey, isIntakeKeyOf } from '@/infrastructure/storage/intake-photo-key'

describe('intakePhotoKey', () => {
  it('is intake/<htx>/<uuid> with the extension of the mime type', () => {
    expect(intakePhotoKey('ST', 'image/jpeg')).toMatch(/^intake\/ST\/[0-9a-f-]{36}\.jpg$/)
    expect(intakePhotoKey('ST', 'image/png')).toMatch(/^intake\/ST\/[0-9a-f-]{36}\.png$/)
    expect(intakePhotoKey('ST', 'image/jpeg')).not.toBe(intakePhotoKey('ST', 'image/jpeg'))
  })

  it('belongs to its own cooperative only', () => {
    const key = intakePhotoKey('ST', 'image/png')
    expect(isIntakeKeyOf('ST', key)).toBe(true)
    expect(isIntakeKeyOf('LB', key)).toBe(false)
    expect(isIntakeKeyOf('ST', 'intake/LB/' + key.split('/')[2])).toBe(false)
  })

  it('refuses a key that is not one this module makes', () => {
    for (const key of ['intake/ST/../LB/a.jpg', 'intake/ST/a.jpg', 'intake/ST/x/00000000-0000-0000-0000-000000000000.jpg', 'para/ST/Areas/a.jpg', 'intake/ST/00000000-0000-0000-0000-000000000000.gif', 'intake/ST/']) {
      expect(isIntakeKeyOf('ST', key)).toBe(false)
    }
  })

  it('reads the mime type back from the key', () => {
    expect(intakeMimeOf('intake/ST/00000000-0000-0000-0000-000000000000.jpg')).toBe('image/jpeg')
    expect(intakeMimeOf('intake/ST/00000000-0000-0000-0000-000000000000.png')).toBe('image/png')
    expect(intakeMimeOf('intake/ST/a.gif')).toBeNull()
  })
})
