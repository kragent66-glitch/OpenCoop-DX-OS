// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers
// Mini-app mẫu bằng Node.js, chỉ dùng thư viện chuẩn: chào người dùng bằng claim trong access token (spec §8), và dùng dịch vụ lõi
// (đăng ký bể, ghi kiểm toán) cùng một webhook n8n làm nghiệm thu giao thức plugin (spec 2026-11-30, §7).
'use strict'
const crypto = require('node:crypto')
const http = require('node:http')
const { callCore } = require('./core.js')

const ROLES = ['farmer', 'officer', 'accountant', 'manager']
const PREFIX = '/apps/hello-node' // every link and form goes back through the web proxy and the gateway
let hookCalls = 0 // in memory: this sample queries no database, a restart of the container resets it
const KIND = 'sample_tank'
const CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/ // the core's rule for an asset code
const THEMES = ['light', 'dark'] // the shell passes ?theme=; without it /dxos-app.css follows the system setting

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

// No signature check: only APISIX reaches this container, after it verified the token (trust boundary, spec §6.2).
function claims(header) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null
  try {
    const data = JSON.parse(Buffer.from(header.slice(7).split('.')[1], 'base64url').toString('utf8'))
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null
  } catch {
    return null
  }
}

// Only APISIX knows DXOS_APP_GATEWAY_SECRET and sets it in X-Dxos-App-Gateway; without the secret nothing passes.
function fromGateway(header) {
  const secret = Buffer.from(process.env.DXOS_APP_GATEWAY_SECRET || '')
  const given = Buffer.from(typeof header === 'string' ? header : '')
  return secret.length > 0 && given.length === secret.length && crypto.timingSafeEqual(given, secret)
}

function layout(title, content, theme) {
  const themeAttr = theme ? ` data-theme="${theme}"` : ''
  return `<!doctype html><html lang="vi"${themeAttr}><head><meta charset="utf-8"><title>${title}</title>
<link rel="stylesheet" href="/dxos-app.css"></head><body><main>
${content}</main></body></html>`
}

function page(user, theme) {
  const access = user.realm_access
  const roles = access && Array.isArray(access.roles) ? access.roles : [] // an odd claim means no roles, never a crash
  const name = escapeHtml(user.name || user.preferred_username || '')
  const htx = escapeHtml(user.htx_code || '')
  const role = escapeHtml(ROLES.filter((r) => roles.includes(r)).join(', '))
  return layout('Xin chào', `<h1>Xin chào ${name}, HTX ${htx}, vai trò ${role}</h1><p>Ứng dụng mẫu viết bằng Node.js.</p>`, theme)
}

function tanksPage(user, theme, assets, error) {
  const rows = assets
    .filter((asset) => asset.active)
    .map((asset) => `<tr><td data-label="Mã bể">${escapeHtml(asset.code)}</td><td data-label="Tên bể">${escapeHtml(asset.name_vi)}</td></tr>`)
    .join('')
  const table = rows ? `<table><thead><tr><th>Mã bể</th><th>Tên bể</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="notice">Chưa có bể nào.</p>'
  const themeInput = theme ? `<input type="hidden" name="theme" value="${theme}">` : ''
  return layout('Bể mẫu', `<h1>Bể mẫu của HTX ${escapeHtml(user.htx_code || '')}</h1>
${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}${table}
<form method="post" action="${PREFIX}/tanks">${themeInput}
<label>Mã bể <input name="code" maxlength="40" pattern="[A-Za-z0-9][A-Za-z0-9_\-]*" required></label>
<label>Tên bể <input name="name" maxlength="80" required></label>
<button type="submit">Đăng ký bể</button></form>`, theme)
}

function reply(res, code, body = '', type = 'text/html; charset=utf-8', extra = {}) {
  res.writeHead(code, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), 'Content-Security-Policy': "script-src 'none'", ...extra })
  res.end(body)
}

function readForm(req, limit = 4096) {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size <= limit) chunks.push(chunk)
    })
    req.on('end', () => resolve(size > limit ? null : new URLSearchParams(Buffer.concat(chunks).toString())))
    req.on('error', () => resolve(null))
  })
}

const isManager = (user) => Boolean(user.realm_access && Array.isArray(user.realm_access.roles) && user.realm_access.roles.includes('manager'))

// Registers the tank in the core, then writes the audit event, both as the signed-in user (user mode): the core takes the
// cooperative from the token, never from this app. Resolves an error text for the page, or '' when both calls worked.
async function registerTank(core, authorization, code, name) {
  const asset = await core({ method: 'PUT', path: `/assets/${KIND}/${code}`, body: { name_vi: name, attributes: {} }, authorization })
  if (!asset.ok) return `Lõi chưa nhận bể (mã ${asset.status}).`
  const audit = await core({ method: 'POST', path: '/audit/events', body: { op: 'TANK_REGISTERED', subject: `${KIND}:${code}`, details: { name } }, authorization })
  return audit.ok ? '' : `Đã đăng ký bể nhưng chưa ghi được kiểm toán (mã ${audit.status}).`
}

async function listTanks(core, authorization) {
  const res = await core({ path: `/assets?kind=${KIND}`, authorization })
  return res.ok && res.data && Array.isArray(res.data.assets) ? { assets: res.data.assets, error: '' } : { assets: [], error: `Chưa lấy được danh sách bể (mã ${res.status}).` }
}

// core is replaceable so the routes can be tested without a core.
function createServer({ core = callCore } = {}) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost')
      if (req.method === 'GET' && url.pathname === '/healthz') return reply(res, 200, 'ok', 'text/plain; charset=utf-8') // the Docker check, the only open path
      if (!fromGateway(req.headers['x-dxos-app-gateway'])) return reply(res, 403, 'Forbidden', 'text/plain; charset=utf-8')
      const theme = THEMES.includes(url.searchParams.get('theme')) ? url.searchParams.get('theme') : ''
      // The public routes: no user and no cooperative. The n8n workflow posts to /hooks/ping, which only counts the call; /hooks/count reads it.
      if (url.pathname === '/hooks/ping' && req.method === 'POST') {
        req.resume()
        hookCalls += 1
        return reply(res, 200, JSON.stringify({ calls: hookCalls }), 'application/json')
      }
      if (url.pathname === '/hooks/count' && req.method === 'GET') return reply(res, 200, JSON.stringify({ calls: hookCalls }), 'application/json')
      const tanks = url.pathname === '/tanks' && (req.method === 'GET' || req.method === 'POST')
      if (!tanks && !(req.method === 'GET' && url.pathname === '/')) return reply(res, 404, 'Không có trang này')
      const user = claims(req.headers.authorization)
      if (!user) return reply(res, 401, 'Cần đăng nhập')
      if (!tanks) return reply(res, 200, page(user, theme))
      if (!isManager(user)) return reply(res, 403, 'Chỉ trưởng HTX dùng trang này')
      let error = ''
      let pageTheme = theme
      if (req.method === 'POST') {
        const form = await readForm(req)
        const code = form && form.get('code')
        const name = form && form.get('name')
        const posted = form && form.get('theme')
        if (THEMES.includes(posted)) pageTheme = posted // the error page keeps the theme the form carried
        if (!code || !CODE.test(code) || !name || name.length > 80) error = 'Mã bể gồm chữ, số, "-" hoặc "_" (tối đa 40 ký tự); tên bể 1 đến 80 ký tự.'
        else error = await registerTank(core, req.headers.authorization, code, name)
        if (!error) return reply(res, 303, '', 'text/plain; charset=utf-8', { Location: `${PREFIX}/tanks${THEMES.includes(posted) ? `?theme=${posted}` : ''}` })
      }
      const { assets, error: listError } = await listTanks(core, req.headers.authorization)
      return reply(res, error ? 422 : 200, tanksPage(user, pageTheme, assets, error || listError))
    } catch (err) {
      console.error('request failed:', err.message) // the message only: a stack could carry request headers
      reply(res, 502, 'Chưa kết nối được lõi hoặc cơ sở dữ liệu', 'text/plain; charset=utf-8')
    }
  })
}

const server = createServer()

module.exports = { server, createServer }

if (require.main === module) {
  if (!process.env.DXOS_APP_GATEWAY_SECRET) console.error('DXOS_APP_GATEWAY_SECRET is not set: refusing every request except /healthz')
  server.listen(8080, '0.0.0.0')
}
