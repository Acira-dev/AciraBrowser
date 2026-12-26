// SPDX-License-Identifier: AGPL-3.0-only
// PAY15 review, second round: a request belongs to the person who started it, "Sign out" ends every sign-in, and what the app shows and what is stored are always the same. Plain Node: the real core and the real shell
// unit, two people, and a network that answers when the test says so. No provider is contacted.
import { request } from 'node:http'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it } from 'vitest'
import * as core from '../../src/cloud'

const require = createRequire(import.meta.url)
const { createProfileAccount, sessionFileOf } = require('../../../../desktop/agent/cloud-auth.cjs')
const ENV = { ACIRA_CLOUD_URL: 'http://127.0.0.1:54421', ACIRA_CLOUD_ANON_KEY: 'anon-fixture', ACIRA_AUTH_PROVIDERS: 'google,microsoft,github' }
const dirs = []
const autos = []
afterEach(() => { while (autos.length) autos.pop().dispose(); while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true }) })
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const box = { available: () => true, encrypt: (s) => 'v1:' + Buffer.from(s).reverse().toString('base64'), decrypt: (c) => Buffer.from(c.slice(3), 'base64').reverse().toString() }
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms = 3000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await settle(10) } throw new Error('timed out') }
const gate = () => { let open; const wait = new Promise((r) => { open = r }); return { wait, open } }
const refused = () => json({ error: { code: 'not_signed_in', message: 'x' } }, 401)

/** `access-<who>-<n>`: a token names its person. */
const tokens = (who, n = 1) => ({ access_token: `access-${who}-${n}`, refresh_token: `refresh-${who}-${n}`, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: who, email: `${who}@example.com` } })
const entitled = (who, plan = 'free') => json({ account: { signedIn: true, userId: who, plan, status: 'none', creditsTotalMicro: 0, creditsUsedMicro: 0 }, entitlements: { includedAi: false, maxParallelWorkers: 1, schedules: true, phone: false, externalAgents: false }, models: { allowlist: [], default: '' }, serverTime: Date.now() })

/** The provider signs in "bea", the mailed code "ann", the password whoever `password(name)` names. `account` / `renew` / `code` / `logout` / `other`: what those services do, told whose token they got (and which). */
/** The sign-in service refusing a renewal, as it answers it: with its own verdict code (a 400 with none is the service's trouble and keeps the session: REVIEW, 17 Dec, in auth.ts refresh). */
const refusedRenewal = () => json({ code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token: Refresh Token Not Found' }, 400)
function make({ account = async (who) => entitled(who), renew = async () => refusedRenewal(), code = async () => json(tokens('bea')), logout = async () => undefined, signIn, other = async () => json({ ok: true }), dir = mkdtempSync(path.join(tmpdir(), 'acira-pay15p-')) } = {}) {
  dirs.push(dir)
  const calls = []
  const opened = []
  let person = 'ann'
  const fetchImpl = async (input, init) => {
    const url = typeof input === 'string' ? input : input.href
    const [, who, n] = /access-([a-z]+)-(\d+)/.exec(new Headers(init?.headers).get('authorization') ?? '') ?? []
    calls.push({ url, who, n: Number(n) })
    if (url.includes('grant_type=pkce')) return code()
    if (url.includes('grant_type=password') || url.endsWith('/verify')) return signIn ? signIn(url) : json(tokens(person))
    if (url.includes('grant_type=refresh_token')) return renew(/refresh-([a-z]+)-/.exec(String(init?.body))?.[1])
    if (url.endsWith('/auth/v1/user')) return json({ id: who, factors: [] })
    if (url.includes('/auth/v1/logout')) { await logout(who); return new Response(null, { status: 204 }) }
    if (/\/functions\/v1\/entitlements(\?|$)/.test(url)) return account(who, Number(n))
    return other(url.replace(/^.*\/functions\/v1/, ''), who, Number(n))
  }
  const tabs = { current: async () => 'panel-tab', open: async (a) => { opened.push(a.url); return { tabId: `tab-${opened.length}` } }, select: async () => undefined, close: async () => undefined, onClosed: () => () => undefined }
  const auth = createProfileAccount({ core, userDataDir: dir, secretBox: box, shell: { openExternal: () => undefined }, env: ENV, fetchImpl, onChange: () => undefined, log: { warn: () => undefined }, signInTab: tabs, tabWatchMs: 20 }, 'profile-1')
  autos.push(auth)
  auth.start()
  const h = auth.ipcHandlers()
  const m = {
    auth, h, calls, dir, cloud: auth.cloud,
    onDisk: () => existsSync(sessionFileOf(path.join(dir, 'acira-agent'), 'profile-1')),
    held: async () => (await auth.cloud.session.current())?.userId ?? null,
    state: () => auth.state(),
    provider: (more = {}) => h['account.signIn']({ kind: 'oauth', provider: 'google', ...more }),
    password: async (who = 'ann') => { person = who; await auth.cloud.signIn({ kind: 'password', email: `${who}@example.com`, authKey: 'derived' }) },
    here: async (who = 'ann') => { await m.password(who); await waitFor(() => m.state().account.userId === who) },
    /** whose token the calls to `part` carried */
    sentAs: (part) => calls.filter((c) => c.url.includes(part)).map((c) => c.who),
    asked: (part, who) => waitFor(() => calls.some((c) => c.url.includes(part) && (!who || c.who === who))),
    answer: () => arrive(`${new URL(opened.at(-1)).searchParams.get('redirect_to')}?code=fixture-code`),
  }
  return m
}
function arrive(url) {
  const page = { text: '', done: false }
  const u = new URL(url)
  const req = request({ host: u.hostname, port: u.port, path: u.pathname + u.search, agent: false }, (res) => { res.on('data', (c) => { page.text += c }); res.on('end', () => { page.done = true }); res.on('error', () => undefined) })
  req.on('error', () => undefined)
  req.end()
  return page
}
const ANN = { signedIn: true, userId: 'ann' }

describe('PAY15: what the app shows and what is stored are the same', () => {
  const outcome = (p) => p.then(() => 'done', (e) => e.code)

  it('a refusal that answers a request of somebody who is no longer here signs nobody out', async () => {
    const g = gate()
    const m = make({ account: async (who) => { if (who === 'bea') await settle(600); return entitled(who) }, renew: async (who) => json(tokens(who, 2)), other: async (url, who, n) => { if (who !== 'bea') return json({ ok: true }); if (n === 2) await g.wait; return refused() } })
    await m.here('ann')
    await m.provider({ consent: true })
    m.answer()
    await waitFor(() => m.calls.some((c) => c.url.includes('/consent') && c.n === 2))
    await m.h['account.cancelSignIn']()
    await waitFor(async () => (await m.held()) === 'ann')
    await settle(700)
    expect(m.state().account).toMatchObject(ANN)
    g.open()
    await settle(150)
    expect(m.state().account).toMatchObject(ANN)
    expect(await m.held()).toBe('ann')
  })
  it('another service that says no (an Insider proof on a computer whose clock is wrong) is not the account that says no', async () => {
    let n = 1
    const m = make({ renew: async (who) => json(tokens(who, ++n)), other: async () => json({ error: 'clock_skew', result: 'clock_skew' }, 401) })
    await m.here('ann')
    expect((await m.cloud.account.fetch(`${m.cloud.config.functionsUrl}/insider-credit`, { method: 'POST', body: '{}' })).status).toBe(401)
    await settle(100)
    expect(m.state().account).toMatchObject(ANN)
    expect(await m.held()).toBe('ann')
  })
  it('a fresh sign-in the account server refuses, also with a renewed token: a password or a mailed code signs nobody in, on screen and on disk, and says so', async () => {
    for (const how of ['password', 'code']) {
      let n = 1
      const m = make({ account: async () => refused(), renew: async (who) => json(tokens(who, ++n)) })
      const shown = []
      m.cloud.account.onChange((s) => shown.push(s.account.signedIn))
      expect(await outcome(how === 'password' ? m.password() : m.cloud.verifyCode('ann@example.com', '123456', { type: 'signup' }))).toBe('auth_failed')
      expect(m.state().account.signedIn).toBe(false)
      expect(await m.held()).toBe(null)
      expect(m.onDisk()).toBe(false)
      await m.cloud.account.refresh({ force: true })
      expect(m.state().account.signedIn).toBe(false)
      expect(shown).not.toContain(true) // nor for a moment on the way
    }
  })
  it('and it touches nobody who was signed in before: they are back, and a sign-in of a provider that was on its way is not', async () => {
    for (const before of ['ann', null]) {
      const g = gate()
      let n = 1
      const m = make({ account: async (who) => { if (who === 'bea') await g.wait; return who === 'cleo' ? refused() : entitled(who) }, renew: async (who) => json(tokens(who, ++n)), signIn: async () => json(tokens(m.next)) })
      if (before) { m.next = 'ann'; await m.here('ann') }
      await m.provider()
      m.answer()
      await m.asked('/entitlements', 'bea')
      m.next = 'cleo'
      const signIn = outcome(m.cloud.verifyCode('cleo@example.com', '123456', { type: 'signup' }))
      await settle(50)
      g.open()
      expect(await signIn).toBe('auth_failed')
      await settle(150)
      expect(await m.held()).toBe(before)
      expect(m.onDisk()).toBe(before !== null)
      if (before) expect(m.state()).toMatchObject({ reachable: true, account: ANN })
      else expect(m.state().account.signedIn).toBe(false)
    }
  })
  it('a server that refuses everybody (a bad deployment) signs nobody out: "cannot be reached" on every read, also after a restart, and the plan is back when it answers again', async () => {
    let no = false
    let n = 1
    const world = { account: async (who) => (no ? refused() : entitled(who, 'pro')), renew: async (who) => json(tokens(who, ++n)) }
    const m = make(world)
    await m.here('ann')
    expect(m.state().account.plan).toBe('pro')
    let ended = 0
    m.cloud.onEnding(() => { ended += 1 })
    const shown = []
    m.cloud.account.onChange((s) => shown.push(s.account.signedIn))
    no = true
    const away = async (app) => { expect(app.state()).toMatchObject({ reachable: false, account: { ...ANN, plan: 'pro' } }); expect(await app.held()).toBe('ann'); expect(app.onDisk()).toBe(true) }
    for (let i = 0; i < 3; i++) { await m.cloud.account.refresh({ force: true }); await settle(30); await away(m) }
    expect(await outcome(m.cloud.acceptTerms().then(() => m.cloud.account.startCheckout('plus')))).not.toBe('done') // any other call that meets the same server
    await settle(50)
    await away(m)
    expect(shown).not.toContain(false)
    expect(ended).toBe(0)
    expect(m.sentAs('/auth/v1/logout')).toEqual([])
    const again = make({ ...world, dir: m.dir })
    await again.cloud.account.refresh({ force: true })
    await away(again)
    no = false
    for (const app of [m, again]) {
      await app.cloud.account.refresh({ force: true })
      expect(app.state()).toMatchObject({ reachable: true, account: { ...ANN, plan: 'pro' } })
    }
    expect(m.calls.filter((c) => c.url.includes('grant_type=password'))).toHaveLength(1) // no new sign-in was needed
  })
  it('the sign-in service refuses the renewal: that ends the session, on screen and on disk', async () => {
    let no = false
    const m = make({ account: async (who) => (no ? refused() : entitled(who)) })
    await m.here('ann')
    no = true
    await m.cloud.account.refresh({ force: true })
    expect(m.state().account.signedIn).toBe(false)
    expect(await m.held()).toBe(null)
    expect(m.onDisk()).toBe(false)
  })
  it('the account says no and the renewal gets no answer: that is "cannot be reached", still signed in, and back with the next read', async () => {
    let no = false
    const m = make({ account: async (who) => (no ? refused() : entitled(who)), renew: async () => { throw new TypeError('fetch failed') } })
    await m.here('ann')
    no = true
    await m.cloud.account.refresh({ force: true })
    expect(m.state()).toMatchObject({ reachable: false, account: ANN })
    expect(m.onDisk()).toBe(true)
    no = false
    await m.cloud.account.refresh({ force: true })
    expect(m.state()).toMatchObject({ reachable: true, account: ANN })
  })
})

describe('PAY15: a request is sent as the person who started it, or not at all', () => {
  const outcome = (p) => p.then(() => 'done', (e) => e.code)

  it('"Delete my account", refused and waiting for the renewal while the person signs out and somebody else signs in: the other account is not deleted', async () => {
    for (const renewed of [true, false]) {
      const g = gate()
      const m = make({ renew: async (who) => { await g.wait; return renewed ? json(tokens(who, 2)) : refusedRenewal() }, other: async (url, who) => (who === 'bea' ? refused() : json({ ok: true })) })
      await m.here('bea')
      const deletion = outcome(m.cloud.deleteAccount())
      await m.asked('grant_type=refresh_token')
      await m.h['account.signOut']()
      await m.here('ann')
      g.open()
      expect(await deletion).toBe('not_signed_in')
      expect(m.sentAs('/delete-account')).toEqual(['bea'])
      expect(await m.held()).toBe('ann')
      expect(m.state().account).toMatchObject(ANN)
    }
  })
  it('nor when the refusal itself comes after somebody else has signed in', async () => {
    const g = gate()
    const m = make({ other: async (url, who) => { if (who !== 'bea') return json({ ok: true }); await g.wait; return refused() } })
    await m.here('bea')
    const deletion = outcome(m.cloud.deleteAccount())
    await m.asked('/delete-account')
    await m.h['account.signOut']()
    await m.here('ann')
    g.open()
    expect(await deletion).toBe('not_signed_in')
    expect(m.sentAs('/delete-account')).toEqual(['bea'])
    expect(await m.held()).toBe('ann')
    expect(m.state().account).toMatchObject(ANN)
  })
  it('the accepted Terms of a sign-in that was given up are not recorded for whoever is back', async () => {
    const g = gate()
    const m = make({ account: async (who) => { if (who === 'bea') await settle(400); return entitled(who) }, renew: async (who) => { await g.wait; return json(tokens(who, 2)) }, other: async (url, who) => (who === 'bea' ? refused() : json({ ok: true })) })
    await m.here('ann')
    await m.provider({ consent: true })
    m.answer()
    await m.asked('grant_type=refresh_token')
    await m.h['account.cancelSignIn']()
    await waitFor(async () => (await m.held()) === 'ann')
    g.open()
    await settle(200)
    expect(m.sentAs('/consent')).toEqual(['bea'])
  })
  it('a request that is still waiting for its first token is not sent as somebody else either', async () => {
    const g = gate()
    const m = make({ renew: async (who) => { await g.wait; return json(tokens(who, 2)) } })
    await m.here('bea')
    const { session } = m.cloud
    const token = outcome(session.getAccessToken({ forceRefresh: true }))
    await m.asked('grant_type=refresh_token')
    await m.h['account.signOut']()
    await m.here('ann')
    g.open()
    expect(await token).toBe('not_signed_in')
  })
  it('the same person, signed out and in again meanwhile: the request goes on with the new sign-in', async () => {
    const g = gate()
    let n = 0
    const m = make({ signIn: async () => json(tokens('ann', ++n)), other: async (url, who, nth) => { if (nth !== 1) return json({ ok: true }); await g.wait; return refused() } })
    await m.here('ann')
    const terms = outcome(m.cloud.acceptTerms())
    await m.asked('/consent')
    await m.h['account.signOut']()
    await m.here('ann')
    g.open()
    expect(await terms).toBe('done')
    expect(m.calls.filter((c) => c.url.includes('/consent')).map((c) => c.n)).toEqual([1, 2])
  })
})

describe('PAY15: "Sign out" and "Delete my account" end a sign-in that is still on its way', () => {
  const nobody = async (m) => { expect(await m.held()).toBe(null); expect(m.onDisk()).toBe(false); expect(m.state()).toMatchObject({ signInPending: false, account: { signedIn: false } }) }

  it('pressed while the provider\'s code is being exchanged, the server slow to hear of the sign-out: nobody is signed in, now and later', async () => {
    const code = gate()
    const out = gate()
    const m = make({ account: async (who) => { if (who === 'bea') await settle(300); return entitled(who) }, code: async () => { await code.wait; return json(tokens('bea')) }, logout: async (who) => { if (who === 'ann') await out.wait } })
    await m.here('ann')
    await m.provider()
    const page = m.answer()
    await m.asked('grant_type=pkce')
    const signedOut = m.h['account.signOut']()
    await m.asked('/auth/v1/logout', 'ann')
    code.open()
    await settle(100)
    out.open()
    await signedOut
    await nobody(m)
    await settle(500)
    await nobody(m)
    await m.asked('/auth/v1/logout', 'bea') // the half-made one ends on the server too
    await waitFor(() => page.done)
    expect(page.text).toContain('Sign-in cancelled')
    expect(page.text).not.toContain('You are signed in')
  })
  it('pressed while the account of the second sign-in loads: both sign-ins end, here and on the server', async () => {
    const g = gate()
    const m = make({ account: async (who) => { if (who === 'bea') await g.wait; return entitled(who) } })
    await m.here('ann')
    await m.provider()
    m.answer()
    await m.asked('/entitlements', 'bea')
    await m.h['account.signOut']()
    await nobody(m)
    g.open()
    await settle(150)
    await nobody(m)
    expect(new Set(m.sentAs('/auth/v1/logout'))).toEqual(new Set(['ann', 'bea']))
  })
  it('"Delete my account" pressed while a second sign-in is on its way deletes the account that is shown', async () => {
    const g = gate()
    const m = make({ account: async (who) => { if (who === 'bea') await g.wait; return entitled(who) } })
    await m.here('ann')
    await m.provider()
    m.answer()
    await m.asked('/entitlements', 'bea')
    expect(m.state().account).toMatchObject(ANN)
    await m.cloud.deleteAccount()
    expect(m.sentAs('/delete-account')).toEqual(['ann'])
    g.open()
    await settle(150)
    await nobody(m)
  })
})

describe('PAY15: a sign-in that ended does not stay in memory', () => {
  const session = (who) => ({ accessToken: `access-${who}-1`, refreshToken: `refresh-${who}-1`, expiresAt: Date.now() + 3_600_000, userId: who })
  const manager = () => core.createSessionManager({ store: core.memorySessionStore(), auth: { signOut: async () => undefined, refresh: async () => { throw new core.CloudError('auth_failed') } } })
  /** true when nothing holds the session any more */
  const gone = async (ref) => {
    setFlagsFromString('--expose-gc')
    const collect = runInNewContext('gc')
    for (let i = 0; i < 20 && ref.deref(); i++) { await settle(5); collect() }
    return ref.deref() === undefined
  }

  it('given up: it is forgotten, and undoing it a second time brings nobody back', async () => {
    const mgr = manager()
    const bea = session('bea')
    await mgr.setSession(bea)
    await mgr.discard(bea)
    await mgr.discard(bea, session('ann'))
    expect(await mgr.current()).toBe(null)
  })
  it('nothing keeps its tokens: given up, or ended by a refused renewal', async () => {
    for (const end of ['discard', 'refused']) {
      const mgr = manager()
      const ref = await (async () => { const bea = session('bea'); await mgr.setSession(bea); await (end === 'discard' ? mgr.discard(bea) : mgr.getAccessToken({ forceRefresh: true }).catch(() => undefined)); return new WeakRef(bea) })()
      expect(await gone(ref), end).toBe(true)
      expect(await mgr.current()).toBe(null)
    }
  })
})
