// SPDX-License-Identifier: AGPL-3.0-only
// GUARD U8 (FIX17's mechanism on the workspace connector sign-in, mcp/integrations/workspace/manager.ts): the rotating refresh token is never lost or double-spent. Fake provider whose refresh tokens are single use, fake clock,
// two managers on one store (two processes). No network, no token in any log.
import { afterEach, describe, expect, it } from 'vitest'
import { loadIntegrationsConfig } from '../../src/mcp/integrations/config'
import { WorkspaceManager } from '../../src/mcp/integrations/workspace/manager'
import { IntegrationError } from '../../src/mcp/integrations/util'
import { memoryStore } from '../mcp/helpers'
import { challengeOf, fakeBrowser, form, json, mockFetch, secretBox } from './helpers'

const CONFIG = loadIntegrationsConfig({ ACIRA_GOOGLE_CLIENT_ID: '123456789012-abcdefghijk.apps.googleusercontent.com', ACIRA_GOOGLE_CLIENT_SECRET: 'g-client-secret' })
const managers: WorkspaceManager[] = []
afterEach(() => { for (const m of managers.splice(0)) m.dispose() })

function world() {
  const store = memoryStore()
  const secrets = secretBox()
  const browser = fakeBrowser()
  let t = 1_800_000_000_000
  const clock = { now: () => t, advance: (ms: number) => void (t += ms) }
  let live = '1//refresh1'
  let n = 1
  const refreshCalls: string[] = []
  const authNeeded: Array<{ provider: string }> = []
  const logs: string[] = []
  const net = mockFetch([
    {
      match: 'https://oauth2.googleapis.com/token',
      method: 'POST',
      handler: ({ body }) => {
        const f = form(body)
        if (f.grant_type === 'authorization_code') {
          const challenge = new URL(browser.opened[browser.opened.length - 1]!).searchParams.get('code_challenge') ?? ''
          if (challengeOf(f.code_verifier ?? '') !== challenge || f.client_secret !== 'g-client-secret' || f.code !== 'authcode1') return json({ error: 'invalid_grant' }, 400)
          return { access_token: 'ya29.access1', refresh_token: '1//refresh1', expires_in: 3600, scope: 'openid email https://www.googleapis.com/auth/gmail.readonly', token_type: 'Bearer' }
        }
        if (f.grant_type === 'refresh_token') {
          refreshCalls.push(f.refresh_token ?? '')
          if (f.refresh_token !== live) return json({ error: 'invalid_grant' }, 400) // single use: a spent (or revoked) token is refused
          n++
          live = `1//refresh${n}`
          return { access_token: `ya29.access${n}`, refresh_token: live, expires_in: 3600, token_type: 'Bearer' }
        }
        return json({ error: 'unsupported_grant_type' }, 400)
      },
    },
    { match: 'https://openidconnect.googleapis.com/v1/userinfo', handler: () => ({ email: 'jordan@example.com' }) },
    { match: 'https://oauth2.googleapis.com/revoke', method: 'POST', handler: () => ({}) },
  ])
  const manager = (fetch: typeof net.fetch = net.fetch): WorkspaceManager => {
    const m = new WorkspaceManager({
      store, secrets, config: CONFIG,
      registry: { registerTool() {}, unregisterTool() {} },
      trustRules: { allowReads: (s) => `rule_${s}`, revoke() {} },
      openUrl: browser.openUrl, onAuthNeeded: (x) => void authNeeded.push(x), fetch, clock, callbackPorts: [0], callbackTimeoutMs: 5000,
      log: (_level, message) => void logs.push(message),
    })
    managers.push(m)
    return m
  }
  const signIn = async (m: WorkspaceManager): Promise<void> => { await m.connect('google', { services: ['gmail'] }); expect((await m.waitForSignIn('google')).connected).toBe(true) }
  return { store, net, clock, refreshCalls, authNeeded, logs, manager, signIn, revoke: () => void (live = 'revoked-elsewhere') }
}

describe('the workspace connector sign-in never loses or double-spends its renewal', () => {
  it('1. the renewed pair is stored before the caller has it; another process finds it and asks nothing', async () => {
    const w = world()
    const a = w.manager()
    await w.signIn(a)
    w.clock.advance(2 * 3_600_000)
    expect(await a.accessToken('google')).toBe('ya29.access2')
    expect(w.refreshCalls).toEqual(['1//refresh1'])
    const b = w.manager() // another process on the same store
    expect(await b.accessToken('google')).toBe('ya29.access2')
    expect(w.refreshCalls).toEqual(['1//refresh1'])
  })

  it('2. callers at once spend the token once, and a later call spends nothing more', async () => {
    const w = world()
    const a = w.manager()
    await w.signIn(a)
    w.clock.advance(2 * 3_600_000)
    const [x, y, z] = await Promise.all([a.accessToken('google'), a.accessToken('google'), a.accessToken('google')])
    expect(new Set([x, y, z])).toEqual(new Set(['ya29.access2']))
    expect(await a.accessToken('google')).toBe('ya29.access2')
    expect(w.refreshCalls).toEqual(['1//refresh1'])
  })

  it('3. a second process that holds the older pair re-reads the store first and spends nothing', async () => {
    const w = world()
    const a = w.manager()
    const b = w.manager()
    await w.signIn(a)
    expect(await a.accessToken('google')).toBe('ya29.access1') // both now hold the first pair in memory
    expect(await b.accessToken('google')).toBe('ya29.access1')
    w.clock.advance(2 * 3_600_000)
    expect(await b.accessToken('google')).toBe('ya29.access2')
    expect(await a.accessToken('google')).toBe('ya29.access2') // A would have spent the spent token: it used B's pair
    expect(w.refreshCalls).toEqual(['1//refresh1'])
  })

  it('4. "already used": ONE re-read; a newer pair is used silently, otherwise the account asks for a sign-in once, never a loop, no token in the log', async () => {
    // (a) another process renews while our refresh request is on its way: the provider then refuses ours
    const w = world()
    const b = w.manager()
    let first = true
    const a = w.manager(async (url, init) => {
      if (first && String(url).includes('oauth2.googleapis.com/token') && String((init as { body?: unknown } | undefined)?.body).includes('refresh_token')) { first = false; await b.accessToken('google') }
      return w.net.fetch(url as never, init as never)
    })
    await w.signIn(a)
    w.clock.advance(2 * 3_600_000)
    expect(await a.accessToken('google')).toBe('ya29.access2')
    expect(w.refreshCalls).toEqual(['1//refresh1', '1//refresh1']) // B's renewal, then our refused one: no third call
    expect(w.authNeeded).toEqual([])
    expect(a.view('google').state).not.toBe('needs_reauth')
    // (b) nothing newer: revoked at the provider
    const v = world()
    const m = v.manager()
    await v.signIn(m)
    v.clock.advance(2 * 3_600_000)
    v.revoke()
    const e = await m.accessToken('google', 'run1').then(() => null, (x: unknown) => x as IntegrationError)
    expect(e).toBeInstanceOf(IntegrationError)
    expect((e as IntegrationError).code).toBe('needs_reauth')
    expect(v.authNeeded).toHaveLength(1)
    expect(m.view('google').state).toBe('needs_reauth')
    const calls = v.refreshCalls.length
    const again = await m.accessToken('google', 'run1').then(() => null, (x: unknown) => x as IntegrationError)
    expect((again as IntegrationError).code).toBe('needs_reauth')
    expect(v.refreshCalls).toHaveLength(calls) // not asked again
    expect(JSON.stringify([v.logs, String(e)])).not.toMatch(/1\/\/refresh|ya29/)
  })

  it('5. a write the store refuses keeps the new pair in memory, logs once without a token, retries at the next use', async () => {
    const w = world()
    const a = w.manager()
    await w.signIn(a)
    let failWrites = false
    const realRepo = w.store.repo.bind(w.store)
    w.store.repo = ((name: string) => {
      const r = realRepo(name as never) as { put(row: unknown): unknown }
      return new Proxy(r, { get: (t, k) => (k === 'put' ? (row: unknown) => { if (failWrites) throw new Error('disk full 1//refresh2 ya29.access2'); return t.put(row) } : Reflect.get(t, k, t)) })
    }) as typeof w.store.repo
    failWrites = true
    w.clock.advance(2 * 3_600_000)
    expect(await a.accessToken('google')).toBe('ya29.access2') // the session keeps working
    expect(await a.accessToken('google')).toBe('ya29.access2')
    expect(w.refreshCalls).toEqual(['1//refresh1']) // never spent again
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).not.toMatch(/1\/\/refresh|ya29/)
    failWrites = false
    expect(await a.accessToken('google')).toBe('ya29.access2') // the retry writes it
    const b = w.manager()
    expect(await b.accessToken('google')).toBe('ya29.access2') // another process finds the new pair in the store
    expect(w.refreshCalls).toEqual(['1//refresh1'])
  })
})
