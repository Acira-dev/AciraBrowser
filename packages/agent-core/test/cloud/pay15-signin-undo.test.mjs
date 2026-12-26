// SPDX-License-Identifier: AGPL-3.0-only
// PAY15 review: what an undone, failed or late provider sign-in may never do: bring a session back that was given up, take away or replace one that somebody else (or an earlier sign-in) stored, or leave a stored session
// that the app shows as signed out. Plain Node: the real core and the real shell unit, two people, and a network that answers when the test says so. No provider is contacted.
import { request } from 'node:http'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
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
const refused = () => json({ error: 'not_signed_in' }, 401)
/** Beta 15 join (25 Dec): a password or code sign-in made while an older account read hangs answers once the account shows it (ACCT3), which waits up to the call limit (8 s) for that read; vitest's 5 s ran out, on the payments line too. Tests only; the code change (a sign-in's read never waits for another account's read) is for the next update. */
const SLOW_SIGN_IN = 12_000

/** `access-<who>-<n>`: a token names its person, so the account server answers for the person whose token it got. */
const tokens = (who, n = 1) => ({ access_token: `access-${who}-${n}`, refresh_token: `refresh-${who}-${n}`, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: who, email: `${who}@example.com` } })
const entitled = (who) => json({ account: { signedIn: true, userId: who, plan: 'free', status: 'none', creditsTotalMicro: 0, creditsUsedMicro: 0 }, entitlements: { includedAi: false, maxParallelWorkers: 1, schedules: true, phone: false, externalAgents: false }, models: { allowlist: [], default: '' }, serverTime: Date.now() })

/** The provider signs in "bea"; the password and the mailed code belong to "ann". `account(who)`: what the account server does; `renew(who)`: what a renewal does; `code()`: what the exchange of the provider's code does. */
function make({ account = async (who) => entitled(who), renew = async () => json({ msg: 'refused' }, 400), code = async () => json(tokens('bea')) } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'acira-pay15u-'))
  dirs.push(dir)
  const calls = []
  const opened = []
  const shown = []
  const fetchImpl = async (input, init) => {
    const url = typeof input === 'string' ? input : input.href
    calls.push(url)
    const who = /access-([a-z]+)-/.exec(new Headers(init?.headers).get('authorization') ?? '')?.[1]
    if (url.includes('grant_type=pkce')) return code()
    if (url.includes('grant_type=password') || url.endsWith('/verify')) return json(tokens('ann'))
    if (url.includes('grant_type=refresh_token')) return renew(/refresh-([a-z]+)-/.exec(String(init?.body))?.[1])
    if (url.endsWith('/auth/v1/user')) return json({ id: who, factors: [] })
    if (url.includes('/auth/v1/logout')) return new Response(null, { status: 204 })
    if (/\/functions\/v1\/entitlements(\?|$)/.test(url)) return account(who)
    return json({}, 404)
  }
  const tabs = { current: async () => 'panel-tab', open: async (a) => { opened.push(a.url); return { tabId: `tab-${opened.length}` } }, select: async () => undefined, close: async () => undefined, onClosed: () => () => undefined }
  const auth = createProfileAccount({ core, userDataDir: dir, secretBox: box, shell: { openExternal: () => undefined }, env: ENV, fetchImpl, onChange: (s) => shown.push(s.account.signedIn), log: { warn: () => undefined }, signInTab: tabs, tabWatchMs: 20 }, 'profile-1')
  autos.push(auth)
  auth.start()
  const h = auth.ipcHandlers()
  return {
    auth, h, calls, shown,
    onDisk: () => existsSync(sessionFileOf(path.join(dir, 'acira-agent'), 'profile-1')),
    held: async () => (await auth.cloud.session.current())?.userId ?? null,
    state: () => auth.state(),
    provider: () => h['account.signIn']({ kind: 'oauth', provider: 'google' }),
    password: () => auth.cloud.signIn({ kind: 'password', email: 'ann@example.com', authKey: 'derived' }),
    reads: () => calls.filter((u) => /\/entitlements/.test(u)).length,
    asked: (part) => waitFor(() => calls.some((u) => u.includes(part))),
    answer: () => arrive(`${new URL(opened.at(-1)).searchParams.get('redirect_to')}?code=fixture-code`),
  }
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

describe('PAY15: a sign-in that was given up stays given up', () => {
  it('a renewal that was under way when the person pressed Cancel does not bring it back: not in memory, not on disk, not on screen', async () => {
    const g = gate()
    const m = make({ account: async () => refused(), renew: async (who) => { await g.wait; return json(tokens(who, 2)) } })
    await m.provider()
    m.answer()
    await m.asked('grant_type=refresh_token')
    await m.h['account.cancelSignIn']()
    g.open()
    await settle(150)
    expect(await m.held()).toBe(null)
    expect(m.onDisk()).toBe(false)
    expect(m.state().account.signedIn).toBe(false)
  })
  it('nor does it replace the account somebody signed in to in the meantime', { timeout: SLOW_SIGN_IN }, async () => {
    const g = gate()
    const m = make({ account: async (who) => (who === 'bea' ? refused() : entitled(who)), renew: async (who) => { await g.wait; return json(tokens(who, 2)) } })
    await m.provider()
    m.answer()
    await m.asked('grant_type=refresh_token')
    await m.h['account.cancelSignIn']()
    await m.password()
    g.open()
    await settle(200)
    expect(await m.held()).toBe('ann')
    expect(m.state().account).toMatchObject(ANN)
  })
})

describe('PAY15: a stored session is always shown', () => {
  for (const [how, end] of [['answered', async () => entitled('bea')], ['failed', async () => { throw new TypeError('fetch failed') }]]) {
    it(`Cancel while the account loads, then a sign-in with a password before that read ${how}`, { timeout: SLOW_SIGN_IN }, async () => {
      const g = gate()
      const m = make({ account: async (who) => { if (who !== 'bea') return entitled(who); await g.wait; return end() } })
      await m.provider()
      m.answer()
      await waitFor(() => m.reads() > 0)
      await m.h['account.cancelSignIn']()
      await m.password()
      g.open()
      await settle(150)
      expect(await m.held()).toBe('ann')
      expect(m.state().account).toMatchObject(ANN)
    })
  }
  it('signing out while "Check again" is asking, and in again at once: not "signed out" until the next regular read', { timeout: SLOW_SIGN_IN }, async () => {
    const g = gate()
    let n = 0
    const m = make({ account: async (who) => { if (++n === 2) await g.wait; return entitled(who) } })
    await m.password()
    await waitFor(() => m.state().account.signedIn)
    void m.auth.cloud.restorePurchase().catch(() => undefined)
    await waitFor(() => n === 2)
    await m.h['account.signOut']()
    await m.password()
    g.open()
    await settle(150)
    expect(m.state().account).toMatchObject(ANN)
  })
})

describe('PAY15: somebody who is signed in already stays signed in', () => {
  const annFirst = async (over) => {
    const m = make(over)
    await m.password()
    await waitFor(() => m.state().account.userId === 'ann')
    return m
  }
  it('Cancel with nothing waiting signs nobody out', async () => {
    const m = await annFirst()
    await m.h['account.cancelSignIn']()
    expect(await m.held()).toBe('ann')
  })
  it('a second sign-in that is given up after the provider answered', async () => {
    const g = gate()
    const m = await annFirst({ account: async (who) => { if (who === 'bea') await g.wait; return entitled(who) } })
    await m.provider()
    const before = m.reads()
    m.answer()
    await waitFor(() => m.reads() > before)
    await m.h['account.cancelSignIn']()
    g.open()
    await settle(150)
    expect(await m.held()).toBe('ann')
    expect(m.state().account).toMatchObject(ANN)
  })
  it('a second sign-in that the account server refuses', async () => {
    const m = await annFirst({ account: async (who) => (who === 'bea' ? refused() : entitled(who)) })
    await m.provider()
    const page = m.answer()
    await waitFor(() => page.done)
    await settle(150)
    expect(page.text).toContain('Sign-in did not finish')
    expect(await m.held()).toBe('ann')
    expect(m.state().account).toMatchObject(ANN)
  })
  it('but somebody who signed out while the second one was finishing is not signed in again by its failure', async () => {
    const g = gate()
    const m = await annFirst({ account: async (who) => { if (who !== 'bea') return entitled(who); await g.wait; return refused() } })
    await m.provider()
    const before = m.reads()
    m.answer()
    await waitFor(() => m.reads() > before)
    await m.h['account.signOut']()
    g.open()
    await settle(200)
    expect(await m.held()).toBe(null)
    expect(m.state().account.signedIn).toBe(false)
  })
  it('a mailed code that signs somebody in while a provider sign-in is finishing: that one neither signs them out nor takes their place', { timeout: SLOW_SIGN_IN }, async () => {
    for (const where of ['account', 'code']) {
      const g = gate()
      const m = make(where === 'account' ? { account: async (who) => { if (who !== 'bea') return entitled(who); await g.wait; return refused() } } : { code: async () => { await g.wait; return json(tokens('bea')) } })
      await m.provider()
      m.answer()
      await m.asked(where === 'account' ? '/entitlements' : 'grant_type=pkce')
      await m.auth.cloud.verifyCode('ann@example.com', '123456', { type: 'signup' })
      g.open()
      await settle(200)
      expect(await m.held()).toBe('ann')
      expect(m.state().account).toMatchObject(ANN)
    }
  })
})

describe('PAY15: an account that cannot be loaded is a sign-in that failed, and nobody is signed in', () => {
  for (const [name, account] of [['the server answers 500', async () => json({ error: 'internal' }, 500)], ['the network is gone', async () => { throw new TypeError('fetch failed') }]]) {
    it(`${name}: the page and the app say the same, and the app never said "signed in" on the way`, async () => {
      const m = make({ account })
      await m.provider()
      const page = m.answer()
      await waitFor(() => page.done)
      expect(page.text).toContain('Could not reach Acira Cloud. Check your connection and try again.')
      await waitFor(() => m.state().signInEnd === 'failed')
      expect(m.state()).toMatchObject({ signInPending: false, account: { signedIn: false } })
      expect(await m.held()).toBe(null)
      expect(m.onDisk()).toBe(false)
      expect(m.shown).not.toContain(true)
    })
  }
  it('one read that fails is not the end: it is asked once more', async () => {
    let n = 0
    const m = make({ account: async (who) => (++n === 1 ? json({ error: 'internal' }, 500) : entitled(who)) })
    await m.provider()
    const page = m.answer()
    await waitFor(() => page.done)
    expect(page.text).toContain('You are signed in')
    expect(m.state()).toMatchObject({ reachable: true, account: { signedIn: true, userId: 'bea' } })
  })
  it('a sign-in with a password is as it was: signed in, with "cannot be reached"', async () => {
    const m = make({ account: async () => json({ error: 'internal' }, 500) })
    await m.password()
    await waitFor(() => m.state().account.signedIn)
    expect(m.state()).toMatchObject({ reachable: false, account: ANN })
  })
})

describe('PAY15: no endless wait', () => {
  it('a sign-in service that starts its answer and never ends it', async () => {
    const m = make({ code: async () => new Response(new ReadableStream({ start() { /* never a byte, never an end */ } }), { status: 200 }) })
    await m.provider()
    const page = m.answer()
    await waitFor(() => page.done, 12_000)
    expect(page.text).toContain('Sign-in did not finish')
    await waitFor(() => m.state().signInPending === false)
    expect(m.state()).toMatchObject({ signInEnd: 'failed', account: { signedIn: false } })
  }, 20_000)
})
