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

describe('the shared client', () => {
  const secret = 'p%40ss'
  const load = (url: string | undefined) => {
    const PrismaClient = jest.fn()
    jest.resetModules()
    jest.doMock('@prisma/client', () => ({ PrismaClient }))
    ;(globalThis as unknown as { prisma?: unknown }).prisma = undefined
    if (url === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = url
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    require('@/infrastructure/db/prisma.client')
    return { PrismaClient, warn }
  }
  afterEach(() => jest.restoreAllMocks())

  it('passes no datasource override and logs nothing when the url has no schema parameter', () => {
    const { PrismaClient, warn } = load(`${base}?sslmode=require`)
    expect(PrismaClient).toHaveBeenCalledTimes(1)
    expect(PrismaClient.mock.calls[0][0]).not.toHaveProperty('datasourceUrl')
    expect(warn).not.toHaveBeenCalled()
  })

  it('passes the cleaned url once and warns once, without any part of the url, when a schema parameter was dropped', () => {
    const { PrismaClient, warn } = load(`${base}?schema=public&sslmode=require`)
    expect(PrismaClient).toHaveBeenCalledTimes(1)
    expect(PrismaClient.mock.calls[0][0].datasourceUrl).toBe(`${base}?sslmode=require`)
    expect(warn).toHaveBeenCalledTimes(1)
    const message = String(warn.mock.calls[0].join(' '))
    expect(message).not.toContain(secret)
    expect(message).not.toContain('agrimarket:')
    expect(message).not.toContain('postgres:5432')
  })

  it('does not warn when the url is unset', () => {
    const { PrismaClient, warn } = load(undefined)
    expect(PrismaClient.mock.calls[0][0]).not.toHaveProperty('datasourceUrl')
    expect(warn).not.toHaveBeenCalled()
  })
})
