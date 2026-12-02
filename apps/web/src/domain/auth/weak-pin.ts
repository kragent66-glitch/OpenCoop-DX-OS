// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

/**
 * A 6-digit PIN that is easy to guess: all digits equal, a run of consecutive
 * digits (ascending or descending, no wrap-around), or one 2-digit pair repeated.
 */
// Input must already be 6 digits: callers validate the format first.
export function isWeakPin(pin: string): boolean {
  const digits = pin.split('').map(Number);
  const allEqual = digits.every((d) => d === digits[0]);
  const ascending = digits.every((d, i) => i === 0 || d === digits[i - 1] + 1);
  const descending = digits.every((d, i) => i === 0 || d === digits[i - 1] - 1);
  const repeatedPair = pin.slice(0, 2).repeat(3) === pin;
  return allEqual || ascending || descending || repeatedPair;
}
