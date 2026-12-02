// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { isWeakPin } from '@/domain/auth/weak-pin';

describe('isWeakPin', () => {
  test.each(['000000', '111111', '999999', '123456', '654321', '012345', '121212', '909090', '456789', '987654', '543210'])(
    'refuses %s',
    (pin) => {
      expect(isWeakPin(pin)).toBe(true);
    }
  );

  test.each(['482915', '903817', '890123', '135790'])('accepts %s', (pin) => {
    expect(isWeakPin(pin)).toBe(false);
  });
});
