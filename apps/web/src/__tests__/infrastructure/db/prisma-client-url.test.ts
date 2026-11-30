/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { withoutSchemaParam } from '@/infrastructure/db/prisma.client'

const base = 'postgresql://agrimarket:p%40ss@postgres:5432/agrimarket'

describe('withoutSchemaParam', () => {
  it('leaves an unset url alone', () => {
    expect(withoutSchemaParam(undefined)).toBeUndefined()
    expect(withoutSchemaParam('')).toBe('')
  })

  it('leaves a url without parameters or without a schema parameter unchanged', () => {
    expect(withoutSchemaParam(base)).toBe(base)
    expect(withoutSchemaParam(`${base}?sslmode=require&connection_limit=5`)).toBe(`${base}?sslmode=require&connection_limit=5`)
  })

  it('drops a schema parameter that stands alone, with its question mark', () => {
    expect(withoutSchemaParam(`${base}?schema=public`)).toBe(base)
  })

  it('drops a schema parameter among others and keeps the rest in order', () => {
    expect(withoutSchemaParam(`${base}?sslmode=require&schema=public&connection_limit=5`)).toBe(`${base}?sslmode=require&connection_limit=5`)
    expect(withoutSchemaParam(`${base}?schema=core&sslmode=require`)).toBe(`${base}?sslmode=require`)
    expect(withoutSchemaParam(`${base}?sslmode=require&schema=public`)).toBe(`${base}?sslmode=require`)
  })

  it('does not touch a parameter that only contains the word schema', () => {
    expect(withoutSchemaParam(`${base}?search_schema=x`)).toBe(`${base}?search_schema=x`)
  })
})
