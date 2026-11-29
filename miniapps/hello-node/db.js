// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers
// A minimal PostgreSQL client for the one query this sample needs: Node has no driver in its standard library.
// shortcut: one connection per query, simple-query protocol, SCRAM-SHA-256 only, no TLS (the network is internal). A plugin
// with real queries installs a driver at build time (the image has no network at run time) instead of growing this file.
'use strict'
const crypto = require('node:crypto')
const net = require('node:net')

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest()

/** The client's SCRAM-SHA-256 answer to the server-first message (RFC 5802, RFC 7677). */
function scramReply({ password, clientFirstBare, serverFirst }) {
  const fields = Object.fromEntries(serverFirst.split(',').map((part) => [part[0], part.slice(2)]))
  const withoutProof = `c=biws,r=${fields.r}`
  const authMessage = `${clientFirstBare},${serverFirst},${withoutProof}`
  const salted = crypto.pbkdf2Sync(password, Buffer.from(fields.s, 'base64'), Number(fields.i), 32, 'sha256')
  const clientKey = hmac(salted, 'Client Key')
  const signature = hmac(crypto.createHash('sha256').update(clientKey).digest(), authMessage)
  const proof = Buffer.from(clientKey.map((byte, i) => byte ^ signature[i]))
  return { final: `${withoutProof},p=${proof.toString('base64')}`, serverSignature: hmac(hmac(salted, 'Server Key'), authMessage).toString('base64') }
}

/** Runs one SQL text (no parameters: pass constants only) and resolves the rows of its last statement as arrays of strings. */
function query(url, sql) {
  const target = new URL(url)
  const user = decodeURIComponent(target.username)
  const password = decodeURIComponent(target.password)
  const database = target.pathname.slice(1)
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: target.hostname, port: Number(target.port || 5432) })
    let buffer = Buffer.alloc(0)
    let scram
    let queried = false
    let settled = false
    const rows = []
    const finish = (err) => {
      if (settled) return
      settled = true
      socket.destroy()
      err ? reject(err) : resolve(rows)
    }
    const send = (type, payload) => {
      const head = Buffer.alloc(5)
      head.write(type)
      head.writeInt32BE(payload.length + 4, 1)
      socket.write(Buffer.concat([head, payload]))
    }
    const cstr = (text) => Buffer.from(`${text}\0`)
    socket.setTimeout(5000, () => finish(new Error('database timeout')))
    socket.on('error', finish)
    socket.on('connect', () => {
      // The app's schema is its search_path, like the other apps (docs/miniapps.md, "Database").
      const params = cstr(`user\0${user}\0database\0${database}\0options\0-c search_path=app_hello_node\0`)
      const head = Buffer.alloc(8)
      head.writeInt32BE(params.length + 8)
      head.writeInt32BE(196608, 4)
      socket.write(Buffer.concat([head, params]))
    })
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      while (buffer.length >= 5 && buffer.length >= buffer.readInt32BE(1) + 1) {
        const size = buffer.readInt32BE(1)
        const type = String.fromCharCode(buffer[0])
        const body = buffer.subarray(5, size + 1)
        buffer = buffer.subarray(size + 1)
        if (type === 'R') {
          const code = body.readInt32BE(0)
          if (code === 10) {
            const nonce = crypto.randomBytes(18).toString('base64')
            scram = { clientFirstBare: `n=,r=${nonce}` }
            const first = Buffer.from(`n,,${scram.clientFirstBare}`)
            const size32 = Buffer.alloc(4)
            size32.writeInt32BE(first.length)
            send('p', Buffer.concat([cstr('SCRAM-SHA-256'), size32, first]))
          } else if (code === 11) {
            const answer = scramReply({ password, ...scram, serverFirst: body.subarray(4).toString() })
            scram.serverSignature = answer.serverSignature
            send('p', Buffer.from(answer.final))
          } else if (code === 12) {
            if (body.subarray(4).toString() !== `v=${scram.serverSignature}`) return finish(new Error('database server failed to prove itself'))
          } else if (code !== 0) {
            return finish(new Error(`unsupported database authentication (${code})`))
          }
        } else if (type === 'D') {
          const count = body.readInt16BE(0)
          const row = []
          let at = 2
          for (let i = 0; i < count; i++) {
            const length = body.readInt32BE(at)
            row.push(length < 0 ? null : body.subarray(at + 4, at + 4 + length).toString())
            at += 4 + Math.max(length, 0)
          }
          rows.push(row)
        } else if (type === 'E') {
          return finish(new Error('database error'))
        } else if (type === 'Z') {
          if (queried) return finish()
          queried = true
          send('Q', cstr(sql))
        }
      }
    })
  })
}

/** The app's database, from DXOS_APP_DB_URL: `hookCall()` records one webhook call and resolves how many there are. */
function fromEnv() {
  return {
    async hookCall() {
      const url = process.env.DXOS_APP_DB_URL
      if (!url) throw new Error('DXOS_APP_DB_URL is not set')
      const rows = await query(url, 'INSERT INTO hook_calls DEFAULT VALUES; SELECT count(*) FROM hook_calls')
      return Number(rows[0][0])
    },
  }
}

module.exports = { fromEnv, query, scramReply }
