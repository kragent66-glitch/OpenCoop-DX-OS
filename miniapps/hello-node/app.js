// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers
// Mini-app mẫu bằng Node.js, chỉ dùng thư viện chuẩn: chào người dùng bằng claim trong access token (spec §8).
'use strict'
const crypto = require('node:crypto')
const http = require('node:http')

const ROLES = ['farmer', 'officer', 'accountant', 'manager']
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

function page(user, theme) {
  const access = user.realm_access
  const roles = access && Array.isArray(access.roles) ? access.roles : [] // an odd claim means no roles, never a crash
  const name = escapeHtml(user.name || user.preferred_username || '')
  const htx = escapeHtml(user.htx_code || '')
  const role = escapeHtml(ROLES.filter((r) => roles.includes(r)).join(', '))
  const themeAttr = theme ? ` data-theme="${theme}"` : ''
  return `<!doctype html><html lang="vi"${themeAttr}><head><meta charset="utf-8"><title>Xin chào</title>
<link rel="stylesheet" href="/dxos-app.css"></head><body><main>
<h1>Xin chào ${name}, HTX ${htx}, vai trò ${role}</h1><p>Ứng dụng mẫu viết bằng Node.js.</p></main></body></html>`
}

function reply(res, code, body = '', type = 'text/html; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), 'Content-Security-Policy': "script-src 'none'" })
  res.end(body)
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost')
  if (req.method === 'GET' && url.pathname === '/healthz') return reply(res, 200, 'ok', 'text/plain; charset=utf-8') // the Docker check, the only open path
  if (!fromGateway(req.headers['x-dxos-app-gateway'])) return reply(res, 403, 'Forbidden', 'text/plain; charset=utf-8')
  if (req.method !== 'GET' || url.pathname !== '/') return reply(res, 404, 'Không có trang này')
  const user = claims(req.headers.authorization)
  if (!user) return reply(res, 401, 'Cần đăng nhập')
  const theme = url.searchParams.get('theme')
  reply(res, 200, page(user, THEMES.includes(theme) ? theme : ''))
})

module.exports = { server }

if (require.main === module) {
  if (!process.env.DXOS_APP_GATEWAY_SECRET) console.error('DXOS_APP_GATEWAY_SECRET is not set: refusing every request except /healthz')
  server.listen(8080, '0.0.0.0')
}
