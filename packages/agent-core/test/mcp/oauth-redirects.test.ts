// SPDX-License-Identifier: AGPL-3.0-only
// S3 security review (SEC-M1): guardedFetch used to check only the FIRST address. The platform fetch then followed redirects on its own,
// so a connector server (or its authorization server) could answer "302 -> http://169.254.169.254/..." or "-> http://127.0.0.1:<port>/..."
// and Acira's main process would make that request (SSRF), carrying the connector's bearer token along when the hop stayed on one origin.
import { describe, expect, it, vi } from 'vitest'
import { guardedFetch } from '../../src/mcp/oauth'

const redirect = (to: string, status = 302) => new Response(null, { status, headers: { location: to } })
const ok = () => new Response('{"ok":true}', { status: 200 })

function script(steps: Array<(url: string, init: RequestInit | undefined) => Response>) {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = []
  const inner = vi.fn(async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    const step = steps[calls.length - 1]
    if (!step) throw new Error('unexpected extra request to ' + String(url))
    return step(String(url), init)
  })
  return { inner, calls, fetch: guardedFetch(inner as never) }
}

describe('guardedFetch follows redirects only where the first request could have gone', () => {
  it('asks the platform NOT to follow redirects itself', async () => {
    const s = script([ok])
    await s.fetch('https://idp.example/.well-known/oauth-authorization-server')
    expect(s.calls[0]!.init?.redirect).toBe('manual')
  })

  it('refuses a redirect from a public server to a cloud-metadata address, a loopback port or a LAN address', async () => {
    for (const target of ['http://169.254.169.254/latest/meta-data/', 'https://169.254.169.254/x', 'http://127.0.0.1:9222/json', 'https://127.0.0.1/admin', 'https://10.0.0.5/admin', 'https://192.168.1.1/', 'https://intranet/secret', 'https://printer.local/', 'https://[::1]/x', 'https://[fe80::1]/x']) {
      const s = script([() => redirect(target), ok])
      await expect(s.fetch('https://mcp.example.com/.well-known/oauth-protected-resource'), target).rejects.toThrow(/Blocked/)
      expect(s.calls, `${target} must not be requested`).toHaveLength(1)
    }
  })

  it('refuses a downgrade to plain http and any non-web scheme', async () => {
    for (const target of ['http://evil.example/x', 'file:///etc/passwd', 'ftp://evil.example/x', 'https://user:pw@evil.example/x']) {
      const s = script([() => redirect(target), ok])
      await expect(s.fetch('https://mcp.example.com/mcp'), target).rejects.toThrow(/Blocked/)
      expect(s.calls).toHaveLength(1)
    }
  })

  it('follows a normal https redirect, resolving a relative Location, and returns the final answer', async () => {
    const s = script([() => redirect('/moved/mcp', 308), (url) => { expect(url).toBe('https://mcp.example.com/moved/mcp'); return ok() }])
    const res = await s.fetch('https://mcp.example.com/mcp', { method: 'POST', headers: { authorization: 'Bearer tok-1', 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0"}' })
    expect(res.status).toBe(200)
    expect(s.calls).toHaveLength(2)
    // 308 keeps the method and the body, and the token stays on the same origin
    expect(s.calls[1]!.init?.method).toBe('POST')
    expect(s.calls[1]!.init?.body).toBe('{"jsonrpc":"2.0"}')
    expect(new Headers(s.calls[1]!.init?.headers).get('authorization')).toBe('Bearer tok-1')
  })

  it('drops the bearer token and cookies when a redirect leaves the origin; a 303 becomes a body-less GET', async () => {
    const s = script([() => redirect('https://cdn.other.example/doc', 303), ok])
    await s.fetch('https://mcp.example.com/mcp', { method: 'POST', headers: { authorization: 'Bearer tok-1', cookie: 'sid=1', 'content-type': 'application/json', accept: 'application/json' }, body: 'secret-body' })
    const h = new Headers(s.calls[1]!.init?.headers)
    expect(h.get('authorization')).toBeNull()
    expect(h.get('cookie')).toBeNull()
    expect(h.get('content-type')).toBeNull()
    expect(h.get('accept')).toBe('application/json')
    expect(s.calls[1]!.init?.method).toBe('GET')
    expect(s.calls[1]!.init?.body).toBeUndefined()
  })

  it('gives up after five hops', async () => {
    const s = script(Array.from({ length: 8 }, (_, i) => () => redirect(`https://h${i + 1}.example/next`)))
    await expect(s.fetch('https://h0.example/start')).rejects.toThrow(/too many/)
    expect(s.calls.length).toBeLessThanOrEqual(7)
  })

  it('a connector that is itself on this computer or a LAN may redirect within it', async () => {
    const s = script([() => redirect('http://127.0.0.1:5000/b'), ok])
    expect((await s.fetch('http://127.0.0.1:5000/a')).status).toBe(200)
    const lan = script([() => redirect('https://10.0.0.6/mcp'), ok])
    expect((await lan.fetch('https://10.0.0.5/mcp')).status).toBe(200)
  })

  it('a cloud-metadata address is refused even as the FIRST address', async () => {
    const s = script([ok])
    await expect(s.fetch('https://169.254.169.254/latest/meta-data')).rejects.toThrow(/Blocked/)
    expect(s.calls).toHaveLength(0)
  })
})
