// SPDX-License-Identifier: AGPL-3.0-only
// FIX6 (REVIEW4 R4-01, proof p5 (a)): deleting `<userData>/guard` (install key + offline store) used to give 5 more offline tasks each time. RULED 10 Dec 2026 by the team: the offline allowance is a
// server-signed GRANT bound to the install key; an install that never reached the server (a new key) holds none, so it may not start a task offline.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createGuardNet } from '../../src/guard/net'
import type { GuardTransport } from '../../src/guard/net'

const deadTransport = () => ({ async connect() { throw new Error('blocked') }, async nonce() { throw new Error('blocked') }, async nonceInfo() { throw new Error('blocked') }, async send() { throw new Error('blocked') }, close() {} }) as unknown as GuardTransport

describe('FIX6 R4-01: a deleted guard folder gives no offline start (no grant: never registered)', () => {
  it('4 deletions -> 0 offline starts', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'fix6-wipe-')), 'guard')
    let started = 0, refused = 0
    for (let launch = 0; launch < 4; launch++) {
      const net = createGuardNet({ endpoint: 'https://guard.example', dir, keys: null, transportFactory: deadTransport })
      expect(net.identity()).not.toBeNull()
      net.link.noteFailure() // the server cannot be reached
      for (let i = 0; i < 7; i++) (net.tryStartTask(`l${launch}t${i}`).ok ? started++ : refused++)
      const again = createGuardNet({ endpoint: 'https://guard.example', dir, keys: null, transportFactory: deadTransport })
      again.identity(); again.link.noteFailure()
      if (again.tryStartTask(`l${launch}x`).ok) started++
      else refused++
      rmSync(dir, { recursive: true, force: true }) // the person deletes the guard folder (install key + store)
    }
    expect(started).toBe(0)
    expect(refused).toBe(4 * 8)
  })
})
