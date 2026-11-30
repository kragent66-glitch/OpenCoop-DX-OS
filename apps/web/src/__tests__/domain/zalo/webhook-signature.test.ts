// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { verifyAndParseZaloEvent } from '@/domain/zalo/webhook-signature'

// The formula and header of Zalo's webhook signature are NOT confirmed from an official page (see docs/api-contract.md).
// Until they are, this seam refuses every request, whatever it carries, instead of guessing.
describe('verifyAndParseZaloEvent', () => {
  it.each([
    ['no signature header', {}],
    ['a header that looks right', { 'x-zevent-signature': 'mac=abc' }],
  ])('never accepts an event: %s', (_name, headers) => {
    const verdict = verifyAndParseZaloEvent({ appId: '1', rawBody: '{"event_name":"user_send_text"}', headers: new Headers(headers), secret: 's' })
    expect(verdict).toEqual({ status: 'not_verified' })
  })
})
