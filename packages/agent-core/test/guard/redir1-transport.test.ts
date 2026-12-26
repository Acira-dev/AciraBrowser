// SPDX-License-Identifier: AGPL-3.0-only
// REDIR1 (RULED 15 Dec 2026 by the team): the guard transport asked Electron's net.fetch for redirect:'error'; with the browser line's keep-requests (cancel = "stop listening") the engine FOLLOWED a redirect and sent our headers
// (Authorization: Bearer) to the new host. The transport now asks for 'manual' and refuses every redirect itself, BEFORE the body is read, with the same error as before (a TypeError, cause code "other"), no second request.
import { describe, expect, it } from 'vitest'
import { createHttpTransport } from '../../src/guard/net/transport'
import { failureCause } from '../../src/guard/net/cause'
import type { GuardTransport } from '../../src/guard/net'

type Seen = { url: string; redirect?: string; headers?: Record<string, string> }
function rig(answer: (n: number) => { status: number; type?: string; redirected?: boolean; body?: unknown } | Error) {
  const seen: Seen[] = []; let bodyRead = 0
  const t = createHttpTransport('https://guard.example', {
    fetch: async (url, init) => {
      seen.push({ url, ...(init?.redirect ? { redirect: init.redirect } : {}), ...(init?.headers ? { headers: init.headers } : {}) })
      const a = answer(seen.length)
      if (a instanceof Error) throw a
      return { status: a.status, ...(a.type ? { type: a.type } : {}), ...(a.redirected !== undefined ? { redirected: a.redirected } : {}), async json() { bodyRead++; return a.body } }
    },
  }) as GuardTransport
  return { t, seen, bodyRead: () => bodyRead }
}
const env = { call: 'permit', seq: 1 } as never

describe('REDIR1: the guard transport refuses every redirect itself', () => {
  it('REDIR1-01: a 302 whose body looks like a valid nonce answer is refused: no body read, no second request, redirect asked as manual', async () => {
    const r = rig(() => ({ status: 302, body: { nonce: 'forged-nonce' } }))
    await expect(r.t.nonce()).rejects.toBeInstanceOf(TypeError)
    expect(r.seen.length).toBe(1)
    expect(r.seen[0]!.redirect).toBe('manual')
    expect(r.bodyRead()).toBe(0)
  })

  it('REDIR1-02: a 301 / 303 / 307 / 308 to a call (which carries the Authorization header) is refused the same way', async () => {
    for (const status of [301, 303, 307, 308, 399]) {
      const r = rig(() => ({ status, body: { ok: true, call: 'permit', seq: 1, body: {}, next_nonce: 'n', server_time: 1 } }))
      await expect(r.t.send(env, 'rid', 'tok-1')).rejects.toBeInstanceOf(TypeError)
      expect(r.seen.length).toBe(1)
      expect(r.seen[0]!.redirect).toBe('manual')
      expect(r.seen[0]!.headers?.authorization).toBe('Bearer tok-1') // it went to the configured origin only; nothing was followed
      expect(r.bodyRead()).toBe(0)
    }
  })

  it('REDIR1-03: an opaque redirect (status 0) and a response that says it was redirected are refused too', async () => {
    const a = rig(() => ({ status: 0, type: 'opaqueredirect', body: { nonce: 'x' } }))
    await expect(a.t.nonce()).rejects.toBeInstanceOf(TypeError)
    expect(a.bodyRead()).toBe(0)
    const b = rig(() => ({ status: 200, redirected: true, body: { nonce: 'x' } }))
    await expect(b.t.nonce()).rejects.toBeInstanceOf(TypeError)
    expect(b.bodyRead()).toBe(0)
  })

  it('REDIR1-04: Electron\'s own manual mode rejects ("Redirect was cancelled"): the same error reaches the caller, cause "redirect"', async () => {
    const r = rig(() => new TypeError('Redirect was cancelled'))
    const e = await r.t.nonce().catch((x) => x)
    expect(e).toBeInstanceOf(TypeError)
    expect(failureCause(e)).toBe('redirect') // RULED 15 Dec 2026 (the team, REDIR2: the connection's cause code says "redirect" for this refusal instead of "other")
    expect(r.seen.length).toBe(1)
  })

  it('REDIR1-05: control: a plain 200 answer still works, and a 4xx / 5xx answer is not a redirect', async () => {
    const ok = rig(() => ({ status: 200, body: { nonce: 'n-1', pow_difficulty: 3 } }))
    await expect(ok.t.nonce()).resolves.toBe('n-1')
    expect(ok.seen[0]!.redirect).toBe('manual')
    const down = rig(() => ({ status: 503, body: { nonce: 'n-2' } }))
    await expect(down.t.nonce()).resolves.toBe('n-2') // as before: a non-redirect status is read like any answer (the signed answer check follows)
  })
})
