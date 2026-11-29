// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { signInRedirect } from '@/lib/auth/sign-in-redirect'

const base = 'https://app.example.test'

describe('signInRedirect', () => {
  it('turns a bare home into a URL the middleware sends to the role home', () => {
    expect(signInRedirect(`${base}/`, base)).toBe(`${base}/?from=auth`)
    expect(signInRedirect('/', base)).toBe(`${base}/?from=auth`)
    expect(signInRedirect(base, base)).toBe(`${base}/?from=auth`)
  })

  it('keeps any other same-origin target, relative or absolute', () => {
    expect(signInRedirect('/manager/lots?page=2', base)).toBe(`${base}/manager/lots?page=2`)
    expect(signInRedirect(`${base}/telegram/open?x=1`, base)).toBe(`${base}/telegram/open?x=1`)
    expect(signInRedirect(`${base}/?lot=TC-1`, base)).toBe(`${base}/?lot=TC-1`)
  })

  it('never leaves the site, like the Auth.js default', () => {
    expect(signInRedirect('https://evil.example/', base)).toBe(base)
    expect(signInRedirect('//evil.example/x', base)).toBe(base)
  })
})
