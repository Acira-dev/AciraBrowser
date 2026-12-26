// SPDX-License-Identifier: AGPL-3.0-only
// FIX2 (L2): the typed-facts guard is a CONTENT check: a free string is an opaque token (no sentence, no address), derived facts (`x.*`) are boolean / number, numbers and the whole body are bounded, and what is sent
// is a DEEP COPY made from the values that were checked (no sharing with the caller, a getter is read once).
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkTypedFacts, checkTypedFactsCopy, createGuardConnection, createGuardLink, createInstallKey } from '../../src/guard/net'
import type { GuardResponse, GuardTransport } from '../../src/guard/net'

describe('L2: free strings are tokens, not sentences', () => {
  it('a sentence or an address in a `reason`, a `why_class` or an `x.*` value is refused (it was accepted before: <= 64 characters of anything)', () => {
    expect(checkTypedFacts({ reason: 'my password is hunter2 and pin 4455' })).toMatchObject({ ok: false, why: 'bad_token' })
    expect(checkTypedFacts({ why_class: 'bob@example.com' })).toMatchObject({ ok: false, why: 'bad_token' })
    expect(checkTypedFacts({ via: 'pay 4500 EUR now' })).toMatchObject({ ok: false, why: 'bad_token' })
    expect(checkTypedFacts({ m: 'decideCase', i: { 'x.note': 'bob@example.com asked for wire 4500 EUR' } })).toMatchObject({ ok: false })
  })
  it('the tokens the wire really carries still pass: class names, template ids, versions, a MAC, a base64 key, a digit string, an empty string', () => {
    for (const body of [
      { reason: 'none', why_class: 'why.default.allow', question_tpl: 'q.ok', platform: 'win32', app_version: '14.9.0-beta.1', phase: 'p1' },
      { digest_mac: 'a'.repeat(64), public_key: 'MCowBQYDK2VwAyEA+/=abc', pow_counter: 123456 },
      { reason: '', carried: 'own_words', site: 'shop.example.co.uk', flags: ['assent'], tier: 1 },
    ]) expect(checkTypedFacts(body), JSON.stringify(body)).toEqual({ ok: true })
  })
  it('a derived fact (`x.*`) is a boolean or a number, never text, never a container', () => {
    expect(checkTypedFacts({ 'x.is_write': true, 'x.bound.3': 7, 'x.n': 0 }).ok).toBe(true)
    for (const v of ['yes', 'a.b', '', ['a'], { site: 'a.com' }]) expect(checkTypedFacts({ 'x.is_write': v }).ok, JSON.stringify(v)).toBe(false)
  })
  it('the existing refusals stay: long strings, unknown keys, non-host sites', () => {
    expect(checkTypedFacts({ reason: 'x'.repeat(65) })).toMatchObject({ ok: false, why: 'long_string' })
    expect(checkTypedFacts({ page_text: 'hi' })).toMatchObject({ ok: false, why: 'unknown_key' })
    expect(checkTypedFacts({ site: 'https://a.com/path?q=secret' })).toMatchObject({ ok: false, why: 'bad_site' })
  })
})

describe('L2: numbers, depth and size are bounded', () => {
  it('a number is finite and within 1e15 (a timestamp in milliseconds fits)', () => {
    expect(checkTypedFacts({ pow_counter: 1_800_000_000_000, tier: -1 }).ok).toBe(true)
    for (const n of [1e16, -1e16, Infinity, -Infinity, Number.NaN]) expect(checkTypedFacts({ tier: n }).ok, String(n)).toBe(false)
  })
  it('depth over 10 is refused; so is a body of too many characters even when every string is short', () => {
    let deep: unknown = { tier: 1 }
    for (let i = 0; i < 12; i++) deep = { afacts: [deep] }
    expect(checkTypedFacts(deep)).toMatchObject({ ok: false, why: 'too_deep' })
    const many = { carried: Array.from({ length: 1900 }, (_, i) => `site${i}.example.com`.padEnd(60, 'a').slice(0, 60)) }
    expect(JSON.stringify(many).length).toBeGreaterThan(100_000)
    expect(checkTypedFacts(many)).toMatchObject({ ok: false, why: 'too_big' })
  })
})

describe('L2: what is sent is a deep copy of what was checked', () => {
  it('the copy shares nothing with the caller: changing the original (arrays included) afterwards does not change it', () => {
    const body = { privateSites: ['a.example'], flags: ['assent'], sites: [{ site: 'a.com', named: true }] }
    const r = checkTypedFactsCopy(body, new Set(['privateSites', 'flags', 'sites', 'site', 'named']))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const copy = r.copy as typeof body
    expect(copy).toEqual(body)
    expect(copy).not.toBe(body)
    expect(copy.privateSites).not.toBe(body.privateSites)
    expect(copy.sites[0]).not.toBe(body.sites[0])
    body.privateSites.push('evil.example')
    body.sites[0]!.site = 'evil.example'
    expect(copy.privateSites).toEqual(['a.example'])
    expect(copy.sites[0]!.site).toBe('a.com')
  })
  it('a getter is read ONCE: the copy holds the value that was checked, not what the getter says the next time', () => {
    let reads = 0
    const body = { get reason(): string { reads++; return reads === 1 ? 'ok' : 'bob@example.com wants 4500 EUR' } }
    const r = checkTypedFactsCopy(body)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect((r.copy as { reason: string }).reason).toBe('ok')
    expect(JSON.stringify(r.copy)).toBe('{"reason":"ok"}')
    expect(reads).toBe(1)
  })
  it('an own `__proto__` key and a class instance are refused', () => {
    expect(checkTypedFacts(JSON.parse('{"__proto__": {"x": 1}}')).ok).toBe(false)
    expect(checkTypedFacts(new (class A { reason = 'ok' })()).ok).toBe(false)
  })
})

// ---- through the real connection: the envelope carries the checked copy -------------------------------------------------------------------------------------------------------------------------------
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-09T10:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

describe('L2: through the connection', () => {
  function mk() {
    const sent: unknown[] = []
    const factory = (): GuardTransport => ({
      async connect() {},
      async nonce() { return 'n-1' },
      async send(env) { const e = env as Record<string, unknown>; sent.push(e.body); return { ok: true, call: e.call, seq: e.seq, rid: e.rid, body: {}, next_nonce: 'n-2', server_time: 1 } as GuardResponse },
      close() {},
    })
    const r = createInstallKey({ dir: mkdtempSync(join(tmpdir(), 'guard-l2-')), keys: null }).ensure()
    if (r.state !== 'ready') throw new Error('key')
    const conn = createGuardConnection({ endpoint: 'http://127.0.0.1:1', identity: r.identity, sessionRef: () => 'sess-1', taskId: 'task-1', link: createGuardLink(), transportFactory: factory })
    return { sent, conn }
  }
  it('a sentence in a fact never leaves: not_typed, nothing sent', async () => {
    const { sent, conn } = mk()
    const res = await conn.call('decide_step', { step_no: 1, phase: 'p1', reason: 'my password is hunter2' })
    expect(res).toMatchObject({ ok: false, error: 'not_typed' })
    expect(sent).toEqual([])
  })
  it('a record changed by the caller after the call (shared arrays) goes out as it was checked', async () => {
    const { sent, conn } = mk()
    const flags = ['assent']
    const body = { step_no: 1, phase: 'p1', site: 'example.com', flags }
    const p = conn.call('decide_step', body)
    flags.push('bob@example.com'); body.site = 'evil.example'
    await p
    expect(sent).toEqual([{ step_no: 1, phase: 'p1', site: 'example.com', flags: ['assent'] }])
  })
})
