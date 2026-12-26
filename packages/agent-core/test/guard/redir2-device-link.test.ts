// SPDX-License-Identifier: AGPL-3.0-only
// REDIR2 (RULED 15 Dec 2026 by the team): the device link sends the account's Bearer token; like the guard transport (REDIR1) it asks for redirect 'manual' and refuses every redirect itself, before the body is read, with today's
// 'unavailable' result: a 302, an opaque redirect and a redirected 200 never link. The connection's cause code says "redirect" for this refusal (content-free).
import { describe, expect, it } from 'vitest'
import { createDeviceLinker } from '../../src/guard/device-link'
import { failureCause } from '../../src/guard/net/cause'
import { isRedirect, RedirectRefused } from '../../src/guard/net/redirect'

type Answer = { ok: boolean; status: number; type?: string; redirected?: boolean } | Error
function rig(answer: Answer) {
  const seen: Array<{ url: string; redirect?: string; auth?: string }> = []; const log: string[] = []; let bodyRead = 0
  const linker = createDeviceLinker({
    functionsUrl: 'https://accounts.example/functions/v1', credential: () => 'tok-1', accountRef: () => 'acct-1', identity: () => ({ installId: 'inst-1', publicKey: 'pk-1' }),
    fetch: (async (url: string, init: { redirect?: string; headers?: Record<string, string> }) => {
      seen.push({ url, ...(init.redirect ? { redirect: init.redirect } : {}), ...(init.headers?.authorization ? { auth: init.headers.authorization } : {}) })
      if (answer instanceof Error) throw answer
      return { ...answer, async json() { bodyRead++; return { error: { code: 'device_limit' } } } }
    }) as never,
    log: (what, err) => { log.push(err === undefined ? what : `${what}|${String((err as { message?: string })?.message ?? err)}`) },
  })
  return { linker, seen, log, bodyRead: () => bodyRead }
}

describe('REDIR2: the device link refuses every redirect', () => {
  it('REDIR2-01: a 302 never links: unavailable, asked as manual, body not read, one request, a content-free log code', async () => {
    const r = rig({ ok: false, status: 302 })
    await expect(r.linker.ensure()).resolves.toEqual({ ok: false, reason: 'unavailable' })
    expect(r.linker.linkedFor()).toBeNull()
    expect(r.seen.length).toBe(1)
    expect(r.seen[0]!.redirect).toBe('manual')
    expect(r.seen[0]!.auth).toBe('Bearer tok-1')
    expect(r.bodyRead()).toBe(0)
    expect(r.log).toEqual(['guard.device_link:redirect'])
  })

  it('REDIR2-02: a redirected 200 (ok: true) never links either; nor does an opaque redirect', async () => {
    const a = rig({ ok: true, status: 200, redirected: true })
    await expect(a.linker.ensure()).resolves.toEqual({ ok: false, reason: 'unavailable' })
    expect(a.linker.linkedFor()).toBeNull()
    const b = rig({ ok: false, status: 0, type: 'opaqueredirect' })
    await expect(b.linker.ensure()).resolves.toEqual({ ok: false, reason: 'unavailable' })
    expect(b.linker.linkedFor()).toBeNull()
    expect(a.bodyRead() + b.bodyRead()).toBe(0)
  })

  it('REDIR2-03: Electron\'s manual mode rejects ("Redirect was cancelled"): unavailable, the same log code, nothing linked', async () => {
    const r = rig(new TypeError('Redirect was cancelled'))
    await expect(r.linker.ensure()).resolves.toEqual({ ok: false, reason: 'unavailable' })
    expect(r.linker.linkedFor()).toBeNull()
    expect(r.log).toEqual(['guard.device_link:redirect'])
  })

  it('REDIR2-04: control: a plain 200 links; a 401 and a device_limit answer keep their meaning', async () => {
    const ok = rig({ ok: true, status: 200 })
    await expect(ok.linker.ensure()).resolves.toEqual({ ok: true })
    expect(ok.linker.linkedFor()).toBe('acct-1')
    await expect(rig({ ok: false, status: 401 }).linker.ensure()).resolves.toEqual({ ok: false, reason: 'sign_in_required' })
    await expect(rig({ ok: false, status: 403 }).linker.ensure()).resolves.toEqual({ ok: false, reason: 'device_limit' })
  })

  it('REDIR2-05: the connection cause code says "redirect" (content-free) for our refusal and for Electron\'s rejection; the shared test sees status, type and redirected', () => {
    expect(failureCause(new RedirectRefused())).toBe('redirect')
    expect(failureCause(new TypeError('Redirect was cancelled'))).toBe('redirect')
    expect(failureCause(new TypeError("Attempted to redirect, but redirect policy was 'error'"))).toBe('redirect')
    expect(failureCause(new Error('something else'))).toBe('other')
    expect(isRedirect({ status: 302 })).toBe(true)
    expect(isRedirect({ status: 299 })).toBe(false)
    expect(isRedirect({ status: 400 })).toBe(false)
    expect(isRedirect({ status: 0, type: 'opaqueredirect' })).toBe(true)
    expect(isRedirect({ status: 200, redirected: true })).toBe(true)
    expect(isRedirect({ status: 200 })).toBe(false)
  })
})
