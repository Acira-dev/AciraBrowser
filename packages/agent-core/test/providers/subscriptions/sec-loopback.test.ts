// SPDX-License-Identifier: AGPL-3.0-only
// S3 security review (SEC-I1a): the sign-in redirect for Codex / Claude / OpenRouter is written as `http://localhost:<port>/...`.
// Browsers resolve `localhost` to ::1 first on most machines, but the receiver only held 127.0.0.1:<port>. Any other program that held
// [::1]:<port> therefore received the sign-in result (code + state). For Claude that is the whole sign-in: its state IS the PKCE verifier.
// The receiver now holds the same port on ::1 too, and a port that is taken there is not used.
import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { startLoopback } from '../../../src/providers/subscriptions/oauth-util'
import { subscriptionTestOverrides } from '../../../src/providers/subscriptions/test-overrides'

const open: Array<() => void> = []
afterEach(() => {
  for (const c of open.splice(0)) c()
})

/** A program that holds [::1]:port. Null when this machine has no IPv6 loopback (then there is nothing to defend). */
async function squatV6(port = 0): Promise<{ port: number } | null> {
  return new Promise((resolve) => {
    const s = net.createServer((sock) => sock.destroy())
    s.once('error', () => resolve(null))
    s.listen(port, '::1', () => {
      open.push(() => s.close())
      resolve({ port: (s.address() as net.AddressInfo).port })
    })
  })
}

describe('a `localhost` redirect is held on both loopback addresses', () => {
  it('another program on [::1]:<port> makes that port unusable: a fixed port fails plainly, a flexible list moves on', async () => {
    const squat = await squatV6()
    if (!squat) return
    const ac = new AbortController()
    open.push(() => ac.abort())
    await expect(startLoopback({ ports: [squat.port], path: '/cb', redirectHost: 'localhost', provider: 'X', signal: ac.signal })).rejects.toMatchObject({ code: 'port_in_use' })
    const lb = await startLoopback({ ports: [squat.port, 0], path: '/cb', redirectHost: 'localhost', provider: 'X', signal: ac.signal })
    expect(lb.port).not.toBe(squat.port)
    expect(lb.redirectUri).toBe(`http://localhost:${lb.port}/cb`)
    lb.close()
  })

  it('the result arrives whichever address `localhost` resolves to', async () => {
    const ac = new AbortController()
    open.push(() => ac.abort())
    const lb = await startLoopback({ ports: [0], path: '/cb', redirectHost: 'localhost', expectedState: 's1', provider: 'X', signal: ac.signal })
    const v4 = await fetch(`http://127.0.0.1:${lb.port}/cb?code=x&state=nope`)
    expect(v4.status).toBe(400)
    const v6 = await fetch(`http://[::1]:${lb.port}/cb?code=c6&state=s1`).catch(() => null)
    if (v6) {
      expect(v6.status).toBe(200)
      expect((await lb.result).get('code')).toBe('c6')
    } else {
      // no IPv6 loopback here: the 127.0.0.1 listener still answers
      const ok = await fetch(`http://127.0.0.1:${lb.port}/cb?code=c4&state=s1`)
      expect(ok.status).toBe(200)
    }
    lb.close()
  })

  it('a 127.0.0.1 redirect does not care what holds the same port on ::1', async () => {
    const ac = new AbortController()
    open.push(() => ac.abort())
    const first = await startLoopback({ ports: [0], path: '/cb', redirectHost: '127.0.0.1', provider: 'X', signal: ac.signal })
    const squat = await squatV6(first.port)
    first.close()
    if (!squat) return
    const lb = await startLoopback({ ports: [squat.port], path: '/cb', redirectHost: '127.0.0.1', provider: 'X', signal: ac.signal })
    expect(lb.port).toBe(squat.port)
    lb.close()
  })
})

describe('the QA endpoint override cannot be pointed at another machine', () => {
  const DATA = process.platform === 'win32' ? 'C:\\repo\\.scratch\\.runtime\\profiles\\p1' : '/repo/.scratch/.runtime/profiles/p1'
  const env = (endpoints: unknown) => ({ ACIRA_AGENT_TEST: '1', ACIRA_BROWSER_TEST_DATA: DATA, ACIRA_TEST_SUBSCRIPTION_ENDPOINTS: JSON.stringify({ chatgpt: endpoints }) })
  it('host-confusion spellings are all dropped; real loopback spellings stay', () => {
    const bad = {
      a: 'http://127.0.0.1.evil.example/x',
      b: 'http://localhost.evil.example/x',
      c: 'http://127.0.0.1@evil.example/x',
      d: 'http://localhost:80@evil.example/x',
      e: 'http://[::1]@evil.example/x',
      f: 'http://127.0.0.1\\@evil.example/x',
      g: 'http://127.0.0.1%2f@evil.example/x',
      h: 'https://evil.example/http://127.0.0.1/',
      i: 'ftp://127.0.0.1/x',
      j: 'http://0x7f.0.0.1.evil.example/',
    }
    expect(subscriptionTestOverrides(env(bad), { unpackaged: true })).toEqual({})
    const good = subscriptionTestOverrides(env({ api: 'http://127.0.0.1:5123/v1', token: 'http://localhost:1/t', authorize: 'http://[::1]:9/a' }), { unpackaged: true })
    expect(good.endpoints?.chatgpt).toEqual({ api: 'http://127.0.0.1:5123/v1', token: 'http://localhost:1/t', authorize: 'http://[::1]:9/a' })
  })
  it('a packaged build (Electron without defaultApp) never reads it, whatever the environment says', () => {
    expect(subscriptionTestOverrides(env({ api: 'http://127.0.0.1:5123/v1' }), { unpackaged: false })).toEqual({})
  })
})
