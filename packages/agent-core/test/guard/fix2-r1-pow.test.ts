// SPDX-License-Identifier: AGPL-3.0-only
// FIX2 (R1): a server that names an absurd proof-of-work difficulty cannot freeze the browser: the difficulty is capped with a typed refusal, the search runs in slices that hand the event loop back, Stop ends it, a
// time budget ends it, and the counter is the one the server checks.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createGuardLink, createInstallKey } from '../../src/guard/net'
import type { GuardResponse, GuardTransport } from '../../src/guard/net'
import { MAX_POW_DIFFICULTY, powDifficultyOk, solvePowAsync } from '../../src/guard/net/pow'
import { registerInstall, solvePow } from '../../src/guard/net/register'

/** A nonce whose proof at difficulty 16 needs a good many hashes (so the search spans many slices). */
function slowNonce(installId: string): string {
  for (let i = 0; i < 200; i++) { const n = `nonce-${i}`; if (solvePow(n, installId, 16) > 20_000) return n }
  throw new Error('no slow nonce')
}

describe('R1: proof of work', () => {
  it('the cap, and what counts as a difficulty', () => {
    expect(MAX_POW_DIFFICULTY).toBe(20)
    for (const d of [0, 1, 16, 20]) expect(powDifficultyOk(d), String(d)).toBe(true)
    for (const d of [21, 40, 1e9, -1, 2.5, Number.NaN, Infinity, '16', null, undefined]) expect(powDifficultyOk(d), String(d)).toBe(false)
  })

  it('finds the SAME counter as the synchronous search the server checks, for a spread of difficulties', async () => {
    for (const [nonce, d] of [['a', 0], ['b', 4], ['c', 8], ['d', 12]] as const) expect(await solvePowAsync(nonce, 'inst-1', d)).toEqual({ ok: true, counter: solvePow(nonce, 'inst-1', d) })
  })

  it('the event loop is served while it searches (a timer fires between slices); a synchronous search served none', async () => {
    const nonce = slowNonce('inst-1')
    let ticks = 0
    const iv = setInterval(() => { ticks++ }, 0)
    const r = await solvePowAsync(nonce, 'inst-1', 16)
    clearInterval(iv)
    expect(r).toEqual({ ok: true, counter: solvePow(nonce, 'inst-1', 16) })
    expect(ticks, 'timers ran during the search').toBeGreaterThanOrEqual(3)
  })

  it('Stop ends the search at its next slice with a typed reason; a time budget ends it too', async () => {
    const nonce = slowNonce('inst-1')
    let calls = 0
    expect(await solvePowAsync(nonce, 'inst-1', 16, { cancelled: () => ++calls > 3 })).toEqual({ ok: false, why: 'cancelled' })
    expect(calls).toBe(4)
    let t = 0
    expect(await solvePowAsync(nonce, 'inst-1', 16, { budgetMs: 100, now: () => (t += 30) })).toEqual({ ok: false, why: 'timeout' })
  })

  it('a difficulty over the cap is refused at once: nothing is searched', async () => {
    const t0 = Date.now()
    for (const d of [21, 40, 1e9, -3, 1.5]) expect(await solvePowAsync('n', 'i', d), String(d)).toEqual({ ok: false, why: 'too_hard' })
    expect(Date.now() - t0).toBeLessThan(500)
  })
})

describe('R1: registration', () => {
  function setup(powDifficulty: number | undefined) {
    const r = createInstallKey({ dir: mkdtempSync(join(tmpdir(), 'guard-pow-')), keys: null }).ensure()
    if (r.state !== 'ready') throw new Error('key')
    const st = { sends: 0, closed: 0 }
    const nonce = slowNonce(r.identity.installId)
    const factory = (): GuardTransport => ({
      async connect() {},
      async nonce() { return nonce },
      async nonceInfo() { return { nonce, ...(powDifficulty === undefined ? {} : { powDifficulty }) } },
      async send(env) { st.sends++; const e = env as Record<string, unknown>; return { ok: true, call: e.call, seq: e.seq, rid: e.rid, body: { keys: [] }, next_nonce: 'x', server_time: 1 } as GuardResponse },
      close() { st.closed++ },
    })
    const deps = { endpoint: 'http://127.0.0.1:1', identity: r.identity, transportFactory: factory, link: createGuardLink(), sessionRef: () => 'sess-1', platform: 'win' as const, appVersion: '1.0.0' }
    return { st, deps }
  }

  it('a server that names difficulty 40: typed refusal `pow_too_hard`, nothing sent, the connection closed (the old code hashed for about a minute in the main process, then reported `network`)', async () => {
    const t0 = Date.now()
    const { st, deps } = setup(40)
    expect(await registerInstall(deps)).toEqual({ ok: false, error: 'pow_too_hard' })
    expect(st.sends).toBe(0)
    expect(st.closed).toBe(1)
    expect(Date.now() - t0).toBeLessThan(2000)
  })

  it('the built-in difficulty still registers (the counter is sent and accepted)', async () => {
    const { st, deps } = setup(undefined)
    expect(await registerInstall(deps)).toMatchObject({ ok: true })
    expect(st.sends).toBe(1)
  })

  it('Stop during the search: `cancelled`, nothing sent; a spent budget: `pow_timeout`', async () => {
    const a = setup(16)
    let n = 0
    expect(await registerInstall({ ...a.deps, cancelled: () => ++n > 2 })).toEqual({ ok: false, error: 'cancelled' })
    expect(a.st.sends).toBe(0)
    const b = setup(16)
    let t = 0
    expect(await registerInstall({ ...b.deps, powBudgetMs: 50, now: () => (t += 20) })).toEqual({ ok: false, error: 'pow_timeout' })
    expect(b.st.sends).toBe(0)
  })
})
