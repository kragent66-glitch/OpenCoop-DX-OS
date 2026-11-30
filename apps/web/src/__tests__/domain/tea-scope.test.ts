// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { isTeaOrUnknown } from '@/domain/packs/tea-scope'

test.each([[['tea-core'], true], [['tea-core', 'x'], true], [[], false], [['shrimp'], false], [undefined, true], [null, true]])(
  'packs %j: %s',
  (packs, expected) => expect(isTeaOrUnknown(packs as string[] | undefined)).toBe(expected),
)
