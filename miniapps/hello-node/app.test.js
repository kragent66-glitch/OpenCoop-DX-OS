// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers
// Run from this directory: node --test. Standard library only, like the app.
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { server } = require('./app.js')

const SECRET = 'test-gateway-secret'
const bearer = (claims) => `Bearer h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`

let port
test.before(async () => {
  process.env.DXOS_APP_GATEWAY_SECRET = SECRET
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port
})
test.after(() => server.close())

async function get(path, headers = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { 'X-Dxos-App-Gateway': SECRET, ...headers } })
  return { status: res.status, body: await res.text() }
}

test('refuses a request that did not come through the gateway', async () => {
  const auth = { Authorization: bearer({ sub: 'x' }) }
  for (const gateway of ['wrong', '', SECRET + 'x', SECRET.slice(1)]) {
    for (const path of ['/', '/nope']) assert.equal((await get(path, { ...auth, 'X-Dxos-App-Gateway': gateway })).status, 403, `${gateway} ${path}`)
  }
  const bare = await fetch(`http://127.0.0.1:${port}/`, { headers: auth })
  assert.equal(bare.status, 403)
})

test('healthz is open, even without the gateway header', async () => {
  const res = await fetch(`http://127.0.0.1:${port}/healthz`)
  assert.equal(res.status, 200)
})

test('fails closed without the secret', async () => {
  delete process.env.DXOS_APP_GATEWAY_SECRET
  try {
    assert.equal((await get('/', { Authorization: bearer({ sub: 'x' }), 'X-Dxos-App-Gateway': '' })).status, 403)
    assert.equal((await get('/healthz')).status, 200)
  } finally {
    process.env.DXOS_APP_GATEWAY_SECRET = SECRET
  }
})

test('greets name, HTX and role, escaping the name', async () => {
  const auth = bearer({ name: 'An <b>', htx_code: 'TC', realm_access: { roles: ['accountant', 'x'] } })
  const { status, body } = await get('/', { Authorization: auth })
  assert.equal(status, 200)
  assert.match(body, /Xin chào An &lt;b&gt;, HTX TC, vai trò accountant/)
})

test('an odd realm_access means no roles', async () => {
  for (const realm_access of [['manager'], 'manager', { roles: 'manager' }]) {
    const { status, body } = await get('/', { Authorization: bearer({ realm_access }) })
    assert.equal(status, 200)
    assert.match(body, /vai trò <\/h1>/)
  }
})

test('without a token the page answers 401', async () => {
  assert.equal((await get('/')).status, 401)
  assert.equal((await get('/', { Authorization: 'Bearer nope' })).status, 401)
})

test('sets the theme from the query and ignores an unknown one', async () => {
  const auth = { Authorization: bearer({ sub: 'x' }) }
  assert.match((await get('/?theme=dark', auth)).body, /<html lang="vi" data-theme="dark">/)
  const odd = (await get('/?theme=%22%3E%3Cb%3E', auth)).body
  assert.match(odd, /<html lang="vi">/)
  assert.doesNotMatch(odd, /data-theme/)
})

test('an unknown path is 404 once through the gateway', async () => {
  assert.equal((await get('/nope', { Authorization: bearer({ sub: 'x' }) })).status, 404)
})
