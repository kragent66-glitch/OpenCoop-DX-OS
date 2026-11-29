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

// The routes that use the core and the database, with both replaced by recorders.
const { createServer } = require('./app.js')

const MANAGER = bearer({ name: 'An', htx_code: 'TC', realm_access: { roles: ['manager'] } })
const FARMER = bearer({ name: 'Bình', htx_code: 'TC', realm_access: { roles: ['farmer'] } })

async function withApp(deps, run) {
  const calls = []
  const core = async (call) => {
    calls.push(call)
    return deps.core ? deps.core(call) : { status: 200, ok: true, data: { assets: [] } }
  }
  const app = createServer({ core })
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${app.address().port}`
  const send = (method, path, { headers = {}, body } = {}) =>
    fetch(base + path, { method, body, redirect: 'manual', headers: { 'X-Dxos-App-Gateway': SECRET, ...headers } })
  try {
    await run({ send, calls })
  } finally {
    app.close()
  }
}
const form = (fields) => ({ body: new URLSearchParams(fields).toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })

test('POST /tanks registers the tank, then writes the audit event, both with the user token and no htx', async () => {
  await withApp({}, async ({ send, calls }) => {
    const { body, headers } = form({ code: 'T2', name: 'Bể số 2' })
    const res = await send('POST', '/tanks', { body, headers: { ...headers, Authorization: MANAGER } })
    assert.equal(res.status, 303)
    assert.equal(res.headers.get('location'), '/apps/hello-node/tanks')
    assert.equal(calls.length, 2)
    assert.deepEqual([calls[0].method, calls[0].path, calls[0].body], ['PUT', '/assets/sample_tank/T2', { name_vi: 'Bể số 2', attributes: {} }])
    assert.deepEqual([calls[1].method, calls[1].path], ['POST', '/audit/events'])
    assert.deepEqual(calls[1].body, { op: 'TANK_REGISTERED', subject: 'sample_tank:T2', details: { name: 'Bể số 2' } })
    for (const call of calls) assert.deepEqual([call.authorization, call.htxCode], [MANAGER, undefined])
  })
})

test('POST /tanks keeps the theme and refuses a bad code without calling the core', async () => {
  await withApp({}, async ({ send, calls }) => {
    const ok = form({ code: 'T3', name: 'Bể 3', theme: 'dark' })
    const res = await send('POST', '/tanks', { body: ok.body, headers: { ...ok.headers, Authorization: MANAGER } })
    assert.equal(res.headers.get('location'), '/apps/hello-node/tanks?theme=dark')
    calls.length = 0
    for (const bad of [{ code: '../x', name: 'a' }, { code: 'T1', name: '' }, { code: 'a'.repeat(41), name: 'a' }, { name: 'a' }]) {
      const { body, headers } = form(bad)
      const refused = await send('POST', '/tanks', { body, headers: { ...headers, Authorization: MANAGER } })
      assert.equal(refused.status, 422, JSON.stringify(bad))
      assert.match(await refused.text(), /class="error"/)
    }
    assert.ok(calls.every((call) => call.method === undefined), 'only the listing GETs, no PUT or POST')
  })
})

test('a form that fails validation re-renders the page with the theme it carried', async () => {
  await withApp({}, async ({ send }) => {
    const { body, headers } = form({ code: '../x', name: 'a', theme: 'dark' })
    const res = await send('POST', '/tanks', { body, headers: { ...headers, Authorization: MANAGER } })
    assert.equal(res.status, 422)
    assert.match(await res.text(), /<html lang="vi" data-theme="dark">/)
  })
})

test('a core refusal shows an error on the page and writes no audit event', async () => {
  await withApp({ core: (call) => (call.method === 'PUT' ? { status: 403, ok: false, data: null } : { status: 200, ok: true, data: { assets: [] } }) }, async ({ send, calls }) => {
    const { body, headers } = form({ code: 'T4', name: 'Bể 4' })
    const res = await send('POST', '/tanks', { body, headers: { ...headers, Authorization: MANAGER } })
    assert.equal(res.status, 422)
    assert.match(await res.text(), /Lõi chưa nhận bể \(mã 403\)/)
    assert.equal(calls.some((call) => call.path === '/audit/events'), false)
  })
})

test('GET /tanks lists the active tanks of the core, escaped, and asks it in user mode', async () => {
  const assets = [
    { code: 'T1', name_vi: 'Bể <một>', active: true },
    { code: 'T9', name_vi: 'Đã ngừng', active: false },
  ]
  await withApp({ core: () => ({ status: 200, ok: true, data: { assets } }) }, async ({ send, calls }) => {
    const res = await send('GET', '/tanks?theme=dark', { headers: { Authorization: MANAGER } })
    const html = await res.text()
    assert.equal(res.status, 200)
    assert.match(html, /<html lang="vi" data-theme="dark">/)
    assert.match(html, /Bể &lt;một&gt;/)
    assert.doesNotMatch(html, /Đã ngừng/)
    assert.doesNotMatch(html, /class="error"/)
    assert.deepEqual([calls[0].path, calls[0].authorization, calls[0].htxCode], ['/assets?kind=sample_tank', MANAGER, undefined])
  })
})

test('the tank page is for managers only, and needs a token', async () => {
  await withApp({}, async ({ send, calls }) => {
    assert.equal((await send('GET', '/tanks', { headers: { Authorization: FARMER } })).status, 403)
    assert.equal((await send('POST', '/tanks', { headers: { Authorization: FARMER } })).status, 403)
    assert.equal((await send('GET', '/tanks')).status, 401)
    assert.equal((await send('GET', '/tanks', { headers: { 'X-Dxos-App-Gateway': 'wrong' } })).status, 403)
    assert.equal(calls.length, 0)
  })
})

test('an unreachable core is a 502 that names no secret', async () => {
  await withApp({ core: () => { throw new Error('connect ECONNREFUSED') } }, async ({ send }) => {
    const res = await send('GET', '/tanks', { headers: { Authorization: MANAGER } })
    assert.equal(res.status, 502)
    assert.doesNotMatch(await res.text(), new RegExp(SECRET))
  })
})

test('POST /hooks/ping is public, counts every call in memory, and /hooks/count reads it', async () => {
  await withApp({}, async ({ send, calls }) => {
    const before = (await (await send('GET', '/hooks/count')).json()).calls
    const first = await send('POST', '/hooks/ping', { body: '{"x":1}' })
    const second = await send('POST', '/hooks/ping')
    assert.deepEqual([first.status, (await first.json()).calls], [200, before + 1])
    assert.deepEqual([second.status, (await second.json()).calls], [200, before + 2])
    assert.equal((await (await send('GET', '/hooks/count')).json()).calls, before + 2)
    assert.equal(calls.length, 0) // no user, no cooperative: the core is not called
    assert.equal((await send('POST', '/hooks/ping', { headers: { 'X-Dxos-App-Gateway': 'wrong' } })).status, 403)
    assert.equal((await send('GET', '/hooks/count', { headers: { 'X-Dxos-App-Gateway': 'wrong' } })).status, 403)
  })
})
