// SPDX-License-Identifier: AGPL-3.0-only
// 24 Dec 2026: the install's "registered with this server" mark (guard/net/registered-mark.ts): registered / pending / unknown, per install id and per server; anything in doubt is unknown (register again quietly).
import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRegisteredMark, REGISTERED_FILE, serverOf } from '../../src/guard/net/registered-mark'

const ID = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345'
const OTHER = 'ZyXwVuTsRqPoNmLkJiHgFeDcBa987654'
const dir = () => mkdtempSync(path.join(tmpdir(), 'guard-mark-'))

describe('the registered mark', () => {
  it('nothing written: unknown', () => {
    expect(createRegisteredMark({ dir: dir(), endpoint: 'https://guard.example' }).state(ID)).toBe('unknown')
  })
  it('remember -> registered for this install id at this server, only', () => {
    const d = dir()
    const m = createRegisteredMark({ dir: d, endpoint: 'https://guard.example/' })
    m.remember(ID)
    expect(m.state(ID)).toBe('registered')
    expect(m.state(OTHER), 'another install id (a reset, a copied folder with another key)').toBe('unknown')
    expect(createRegisteredMark({ dir: d, endpoint: 'https://other-guard.example' }).state(ID), 'another server').toBe('unknown')
    expect(createRegisteredMark({ dir: d, endpoint: 'https://GUARD.example/v1' }).state(ID), 'the same origin, written another way').toBe('registered')
  })
  it('pending: a key made here that never registered; forget makes a registered install pending again', () => {
    const m = createRegisteredMark({ dir: dir(), endpoint: 'https://guard.example' })
    m.pending(ID)
    expect(m.state(ID)).toBe('pending')
    m.remember(ID)
    m.forget(ID)
    expect(m.state(ID)).toBe('pending')
  })
  it('a damaged, foreign or older file is unknown (register again quietly), never a throw', () => {
    const d = dir()
    const m = createRegisteredMark({ dir: d, endpoint: 'https://guard.example' })
    for (const raw of ['', '{', 'null', '[]', '{"v":2,"install":"x"}', JSON.stringify({ v: 1, install: ID, server: 'https://guard.example', state: 'maybe' })]) {
      writeFileSync(path.join(d, REGISTERED_FILE), raw)
      expect(m.state(ID), raw).toBe('unknown')
    }
  })
  it('holds only the install id, the server origin and the state; written 0600', () => {
    const d = dir()
    createRegisteredMark({ dir: d, endpoint: 'https://guard.example/v1/x?y=1' }).remember(ID)
    const f = path.join(d, REGISTERED_FILE)
    expect(JSON.parse(readFileSync(f, 'utf8'))).toEqual({ v: 1, install: ID, server: 'https://guard.example', state: 'registered' })
    if (process.platform !== 'win32') expect(statSync(f).mode & 0o777).toBe(0o600)
  })
  it('a malformed install id or no server address writes nothing', () => {
    const d = dir()
    createRegisteredMark({ dir: d, endpoint: 'not an address' }).remember(ID)
    createRegisteredMark({ dir: d, endpoint: 'https://guard.example' }).remember('../../etc')
    expect(createRegisteredMark({ dir: d, endpoint: 'https://guard.example' }).state(ID)).toBe('unknown')
    expect(serverOf('https://Guard.Example:8443/v1')).toBe('https://guard.example:8443')
  })
})
