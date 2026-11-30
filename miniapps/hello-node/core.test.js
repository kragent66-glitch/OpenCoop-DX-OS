// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers
// Run from this directory: node --test. The core is a local server that records what it was sent.
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { callCore } = require('./core.js')

const SECRET = 'test-gateway-secret'
let core
let seen
let reply

test.before(async () => {
  core = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      seen = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() }
      res.writeHead(reply.status, { 'Content-Type': 'application/json' })
      res.end(reply.body)
    })
  })
  await new Promise((resolve) => core.listen(0, '127.0.0.1', resolve))
  process.env.DXOS_CORE_INTERNAL_URL = `http://127.0.0.1:${core.address().port}/`
  process.env.DXOS_APP_GATEWAY_SECRET = SECRET
})
test.after(() => core.close())
test.beforeEach(() => {
  seen = null
  reply = { status: 200, body: '{"ok":true}' }
})

test('sends the app key to the core path, and no htx header in user mode', async () => {
  const res = await callCore({ path: '/assets?kind=sample_tank', authorization: 'Bearer abc.def.ghi' })
  assert.deepEqual([res.status, res.ok, res.data], [200, true, { ok: true }])
  assert.equal(seen.url, '/api/internal/apps/core/assets?kind=sample_tank')
  assert.equal(seen.headers['x-dxos-app-gateway'], SECRET)
  assert.equal(seen.headers.authorization, 'Bearer abc.def.ghi')
  assert.equal(seen.headers['x-dxos-htx'], undefined)
})

test('app mode names the cooperative and sends no authorization', async () => {
  await callCore({ method: 'POST', path: '/audit/events', htxCode: 'TC', body: { op: 'TANK_CLEANED' } })
  assert.equal(seen.method, 'POST')
  assert.equal(seen.headers['x-dxos-htx'], 'TC')
  assert.equal(seen.headers.authorization, undefined)
  assert.equal(seen.headers['x-dxos-app-gateway'], SECRET)
  assert.equal(seen.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(seen.body), { op: 'TANK_CLEANED' })
})

test('exactly one mode: both or neither is refused before anything is sent', async () => {
  await assert.rejects(callCore({ path: '/x', authorization: 'Bearer a', htxCode: 'TC' }), /exactly one/)
  await assert.rejects(callCore({ path: '/x' }), /exactly one/)
  assert.equal(seen, null)
})

test('a refusal comes back as a status with the parsed error, a non-JSON body as null', async () => {
  reply = { status: 403, body: '{"error":{"code":"APP_NOT_ENABLED"}}' }
  const refused = await callCore({ path: '/x', htxCode: 'LB' })
  assert.deepEqual([refused.status, refused.ok, refused.data.error.code], [403, false, 'APP_NOT_ENABLED'])
  reply = { status: 502, body: '<html>bad gateway</html>' }
  assert.equal((await callCore({ path: '/x', htxCode: 'TC' })).data, null)
})

test('never logs the secret, not even when the core is unreachable', async () => {
  const logged = []
  const originals = ['log', 'error', 'warn', 'info', 'debug'].map((name) => [name, console[name]])
  for (const [name] of originals) console[name] = (...args) => logged.push(args.join(' '))
  const url = process.env.DXOS_CORE_INTERNAL_URL
  try {
    await callCore({ path: '/x', htxCode: 'TC' })
    process.env.DXOS_CORE_INTERNAL_URL = 'http://127.0.0.1:1'
    await callCore({ path: '/x', htxCode: 'TC' }).catch((err) => assert.ok(!String(err.stack).includes(SECRET)))
  } finally {
    for (const [name, fn] of originals) console[name] = fn
    process.env.DXOS_CORE_INTERNAL_URL = url
  }
  assert.ok(!logged.join('\n').includes(SECRET))
})

test('fails without the secret instead of calling the core', async () => {
  delete process.env.DXOS_APP_GATEWAY_SECRET
  try {
    await assert.rejects(callCore({ path: '/x', htxCode: 'TC' }), /DXOS_APP_GATEWAY_SECRET/)
    assert.equal(seen, null)
  } finally {
    process.env.DXOS_APP_GATEWAY_SECRET = SECRET
  }
})
