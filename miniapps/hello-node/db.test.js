// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers
// Run from this directory: node --test. The wire protocol itself is proved by the acceptance smoke against the real database.
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { scramReply } = require('./db.js')

test('SCRAM-SHA-256 answers the RFC 7677 example', () => {
  const nonce = 'rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0'
  const answer = scramReply({
    password: 'pencil',
    clientFirstBare: 'n=user,r=rOprNGfwEbeRWgbNEkqO',
    serverFirst: `r=${nonce},s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096`,
  })
  assert.equal(answer.final, `c=biws,r=${nonce},p=dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=`)
  assert.equal(answer.serverSignature, '6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=')
})
