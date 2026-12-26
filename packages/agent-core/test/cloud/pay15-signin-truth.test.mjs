// SPDX-License-Identifier: AGPL-3.0-only
// PAY15: signing in with Google, Microsoft or GitHub says "done" only when the account is really there. The page in the sign-in tab, the "waiting" fact the panel reads and the way the attempt ended all come from the
// SAME end: the account everybody reads. Plain Node: the real core, the real shell unit, a fake tab host and a network that answers when the test says so. No provider is contacted.
import { request } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as core from '../../src/cloud'

const require = createRequire(import.meta.url)
const { createProfileAccount } = require('../../../../desktop/agent/cloud-auth.cjs')
const ENV = { ACIRA_CLOUD_URL: 'http://127.0.0.1:54421', ACIRA_CLOUD_ANON_KEY: 'anon-fixture', ACIRA_AUTH_PROVIDERS: 'google,microsoft,github' }
const dirs = []
const autos = []
afterEach(() => { while (autos.length) autos.pop().dispose(); while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true }) })
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const tokens = (n) => ({ access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'user-1', email: 'jordan@example.com' } })
const entitled = () => json({ account: { signedIn: true, userId: 'user-1', plan: 'free', status: 'none', creditsTotalMicro: 0, creditsUsedMicro: 0 }, entitlements: { includedAi: false, maxParallelWorkers: 1, schedules: true, phone: false, externalAgents: false }, models: { allowlist: [], default: '' }, serverTime: Date.now() })
const box = { available: () => true, encrypt: (s) => 'v1:' + Buffer.from(s).reverse().toString('base64'), decrypt: (c) => Buffer.from(c.slice(3), 'base64').reverse().toString() }
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms = 3000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await settle(10) } throw new Error('timed out') }

function fakeTabs() {
  const log = []
  const closedCbs = new Map()
  let n = 0
  return {
    log, closedCbs,
    current: async () => 'panel-tab',
    open: async (a) => { const tabId = `tab-${++n}`; log.push(['open', a.url]); return { tabId } },
    select: async (id) => { log.push(['select', id]) },
    close: async (id) => { log.push(['close', id]) },
    onClosed: (id, cb) => { closedCbs.set(id, cb); return () => closedCbs.delete(id) },
  }
}

/** `account`: what the account server does with a read; `code`: what the auth service does with a sign-in code. Both may wait for the test. */
function make({ account = async () => entitled(), code = async (n) => json(tokens(n)), renew = async () => json({ msg: 'refused' }, 400) } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'acira-pay15-'))
  dirs.push(dir)
  const pushed = []
  const calls = []
  let n = 0
  const fetchImpl = async (input, init) => {
    const url = typeof input === 'string' ? input : input.href
    calls.push(url)
    if (url.includes('grant_type=pkce')) return code(++n)
    if (url.includes('grant_type=refresh_token')) return renew()
    if (/\/functions\/v1\/entitlements(\?|$)/.test(url)) return account(init)
    return json({}, 404)
  }
  const tabs = fakeTabs()
  const auth = createProfileAccount({ core, userDataDir: dir, secretBox: box, shell: { openExternal: () => undefined }, env: ENV, fetchImpl, onChange: (s) => pushed.push(s), log: { warn: () => undefined }, signInTab: tabs, tabWatchMs: 20 }, 'profile-1')
  autos.push(auth)
  auth.start()
  const h = auth.ipcHandlers()
  const redirect = () => new URL(tabs.log.filter((l) => l[0] === 'open').at(-1)[1]).searchParams.get('redirect_to')
  return { auth, h, tabs, pushed, calls, redirect, closes: () => tabs.log.filter((l) => l[0] === 'close').length, state: () => h['account.state']() }
}

/** The browser arriving at the return address: the page as far as it came, and whether it is complete. */
function arrive(url) {
  const page = { text: '', done: false, failed: false, status: 0, headers: {} }
  const u = new URL(url)
  const req = request({ host: u.hostname, port: u.port, path: u.pathname + u.search, agent: false }, (res) => {
    page.status = res.statusCode
    page.headers = res.headers
    res.on('data', (c) => { page.text += c })
    res.on('end', () => { page.done = true })
    res.on('error', () => { page.failed = true })
  })
  req.on('error', () => { page.failed = true })
  req.end()
  return page
}
const DONE = 'You are signed in'
const gate = () => { let open; const wait = new Promise((r) => { open = r }); return { wait, open } }

describe('PAY15: a provider sign-in is over when the account is there', () => {
  it('while the account loads the tab says it is being finished, nothing says done or "close this tab", and the attempt is still waiting; then all of it at once', async () => {
    const g = gate()
    const m = make({ account: async () => { await g.wait; return entitled() } })
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    const page = arrive(`${m.redirect()}?code=fixture-code`)
    await waitFor(() => m.calls.some((u) => /\/entitlements/.test(u)))
    await settle(150) // several looks of the tab watcher
    expect(page.text).toContain('Finishing your Acira sign-in')
    expect(page.done).toBe(false)
    expect(page.text).not.toContain(DONE)
    expect(page.text).not.toMatch(/close this tab/i)
    const s = await m.state()
    expect(s.signInPending).toBe(true)
    expect(s.signInEnd).toBe(null)
    expect(s.account.signedIn).toBe(false)
    expect(m.closes()).toBe(0) // the tab stays while it waits
    g.open()
    await waitFor(() => page.done)
    expect(page.text).toContain(DONE)
    expect(page.text).toContain('You can close this tab and go back to Acira.')
    await waitFor(async () => (await m.state()).signInPending === false)
    expect((await m.state()).account.signedIn).toBe(true)
    expect((await m.state()).signInEnd).toBe(null)
    await waitFor(() => m.closes() === 1)
  })

  it('the message that brings the account to the panel already says that nothing waits any more', async () => {
    const m = make()
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    m.pushed.length = 0
    arrive(`${m.redirect()}?code=fixture-code`)
    await waitFor(() => m.pushed.some((s) => s.account.signedIn))
    expect(m.pushed.find((s) => s.account.signedIn).signInPending).toBe(false)
    expect(m.pushed.some((s) => !s.account.signedIn && !s.signInPending)).toBe(false) // never "not waiting" and "not signed in" on the way there
  })

  it('the return page keeps its protection: no script, nothing loaded, not stored, no address handed on', async () => {
    const m = make()
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    const page = arrive(`${m.redirect()}?code=fixture-code`)
    await waitFor(() => page.done)
    expect(page.status).toBe(200)
    expect(page.headers['content-security-policy']).toBe("default-src 'none'; style-src 'unsafe-inline'")
    expect(page.headers['cache-control']).toBe('no-store')
    expect(page.headers['referrer-policy']).toBe('no-referrer')
    expect(page.text).not.toMatch(/<script|fixture-code/i)
  })

  it('the same address opened again while the account loads waits too, instead of "Already done, you can close this tab"', async () => {
    const g = gate()
    const m = make({ account: async () => { await g.wait; return entitled() } })
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    const at = m.redirect()
    const first = arrive(`${at}?code=fixture-code`)
    await waitFor(() => m.calls.some((u) => /\/entitlements/.test(u)))
    const again = arrive(`${at}?code=fixture-code`)
    await settle(80)
    expect(again.text).toContain('Finishing your Acira sign-in')
    expect(again.text).not.toMatch(/close this tab|Already done/i)
    g.open()
    await waitFor(() => first.done && again.done)
    expect(again.text).toContain(DONE)
    expect(m.calls.filter((u) => u.includes('grant_type=pkce'))).toHaveLength(1) // the code is spent once
  })

  it('the account server cannot be reached: the page says so, never "You are signed in", and nothing says cancelled', async () => {
    const m = make({ account: async () => { throw new TypeError('fetch failed') } })
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    const page = arrive(`${m.redirect()}?code=fixture-code`)
    await waitFor(() => page.done)
    expect(page.text).toContain('Sign-in did not finish')
    expect(page.text).toContain('Could not reach Acira Cloud. Check your connection and try again.')
    expect(page.text).not.toContain(DONE)
    expect(page.text).not.toMatch(/cancelled/i)
    await waitFor(async () => (await m.state()).signInPending === false)
    const s = await m.state()
    expect(s).toMatchObject({ signInEnd: 'failed', account: { signedIn: false } }) // the form says it did not finish, as the page does
  })

  it('a server that never answers does not hold the sign-in for ever', async () => {
    const m = make({ account: () => new Promise(() => undefined) })
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    const page = arrive(`${m.redirect()}?code=fixture-code`)
    await waitFor(() => page.done, 20_000) // two reads, eight seconds each
    expect(page.text).toContain('Sign-in did not finish')
    expect(page.text).not.toContain(DONE)
    await waitFor(async () => (await m.state()).signInPending === false)
    await waitFor(async () => (await m.state()).signInEnd === 'failed')
    expect((await m.state()).account.signedIn).toBe(false)
  }, 30_000)

  it('a refused code: the page says the sign-in did not finish and the attempt failed', async () => {
    const m = make({ code: async () => json({ msg: 'invalid' }, 400) })
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    const page = arrive(`${m.redirect()}?code=fixture-code`)
    await waitFor(() => page.done)
    expect(page.text).toContain('Sign-in did not finish')
    expect(page.text).toContain('Go back to Acira and try signing in again.')
    expect(page.text).not.toContain(DONE)
    await waitFor(async () => (await m.state()).signInEnd === 'failed')
    expect((await m.state()).signInPending).toBe(false)
  })

  it('a session the account server refuses is a failed sign-in, not a done one and not a cancelled one', async () => {
    const m = make({ account: async () => json({ error: 'not_signed_in' }, 401) })
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    const page = arrive(`${m.redirect()}?code=fixture-code`)
    await waitFor(() => page.done)
    expect(page.text).toContain('Sign-in did not finish')
    expect(page.text).not.toContain(DONE)
    await waitFor(async () => (await m.state()).signInPending === false)
    const s = await m.state()
    expect(s).toMatchObject({ signInEnd: 'failed', account: { signedIn: false } })
  })

  it('nothing of a sign-in that failed is kept: also when only the account server refuses it', async () => {
    const m = make({ account: async () => json({ error: 'not_signed_in' }, 401), renew: async () => json(tokens(9)) })
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    const page = arrive(`${m.redirect()}?code=fixture-code`)
    await waitFor(() => page.done)
    expect(page.text).toContain('Sign-in did not finish')
    await waitFor(async () => (await m.state()).signInEnd === 'failed')
    expect(await m.auth.cloud.session.current()).toBe(null)
  })

  it('a listener that is closed before anybody said how it ended does not leave the page at "finishing"', async () => {
    const lb = await core.startLoopback({ hold: true })
    const page = arrive(`${lb.redirectUri}?code=abc`)
    expect((await lb.result).code).toBe('abc')
    await waitFor(() => page.text.includes('Finishing your Acira sign-in'))
    lb.close()
    await waitFor(() => page.done)
    expect(page.text).toContain('Sign-in did not finish')
    expect(page.text).not.toContain(DONE)
  })
})

describe('PAY15: Cancel means cancelled, closing the tab after the provider answered does not', () => {
  it('Cancel while the account loads: nobody is signed in afterwards, the attempt ended cancelled, the page says so', async () => {
    const g = gate()
    const m = make({ account: async () => { await g.wait; return entitled() } })
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    const page = arrive(`${m.redirect()}?code=fixture-code`)
    await waitFor(() => m.calls.some((u) => /\/entitlements/.test(u)))
    await m.h['account.cancelSignIn']()
    expect((await m.state()).signInPending).toBe(false)
    await waitFor(async () => (await m.state()).signInEnd === 'cancelled')
    await waitFor(() => page.done)
    expect(page.text).toContain('Sign-in cancelled')
    expect(page.text).not.toContain(DONE)
    g.open()
    await settle(80)
    expect((await m.state()).account.signedIn).toBe(false)
    expect(await m.auth.cloud.session.current()).toBe(null)
    expect(m.calls.some((u) => /\/auth\/v1\/logout/.test(u))).toBe(true) // the session the server had made is ended there too
  })

  it('Cancel while a server that does not answer is being waited for: nobody is signed in when that read ends', async () => {
    const g = gate()
    const m = make({ account: async () => { await g.wait; throw new TypeError('fetch failed') } })
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    arrive(`${m.redirect()}?code=fixture-code`)
    await waitFor(() => m.calls.some((u) => /\/entitlements/.test(u)))
    await m.h['account.cancelSignIn']()
    g.open()
    await settle(80)
    expect(await m.state()).toMatchObject({ signInEnd: 'cancelled', signInPending: false, account: { signedIn: false } })
  })

  it('Cancel while the code is still being exchanged: the session is never kept', async () => {
    const g = gate()
    const m = make({ code: async (n) => { await g.wait; return json(tokens(n)) } })
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    arrive(`${m.redirect()}?code=fixture-code`)
    await waitFor(() => m.calls.some((u) => u.includes('grant_type=pkce')))
    await m.h['account.cancelSignIn']()
    expect((await m.state()).signInPending).toBe(false)
    g.open()
    await waitFor(async () => (await m.state()).signInEnd === 'cancelled')
    await settle(50)
    expect((await m.state()).account.signedIn).toBe(false)
    expect(await m.auth.cloud.session.current()).toBe(null)
  })

  it('the person closes the tab while the account loads: their sign-in is finished all the same', async () => {
    const g = gate()
    const m = make({ account: async () => { await g.wait; return entitled() } })
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    arrive(`${m.redirect()}?code=fixture-code`)
    await waitFor(() => m.calls.some((u) => /\/entitlements/.test(u)))
    m.tabs.closedCbs.get('tab-1')()
    expect((await m.state()).signInPending).toBe(true)
    expect((await m.state()).signInTab).toBe(false)
    g.open()
    await waitFor(async () => (await m.state()).account.signedIn)
    expect((await m.state()).signInEnd).toBe(null)
    expect((await m.state()).signInPending).toBe(false)
  })

  it('a new attempt started while the last one was finishing is the one that counts', async () => {
    const g = gate()
    let reads = 0
    const m = make({ account: async () => { if (++reads === 1) await g.wait; return entitled() } })
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    arrive(`${m.redirect()}?code=first`)
    await waitFor(() => reads === 1)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    expect((await m.state()).signInPending).toBe(true)
    expect(await m.auth.cloud.session.current()).toBe(null) // the first one was given up
    g.open()
    const page = arrive(`${m.redirect()}?code=second`)
    await waitFor(() => page.done)
    expect(page.text).toContain(DONE)
    await waitFor(async () => (await m.state()).account.signedIn)
    expect((await m.auth.cloud.session.current()).accessToken).toBe('access-2')
    expect((await m.state()).signInEnd).toBe(null)
  })

  it('an attempt that was given up and ends late says nothing about the one that worked', async () => {
    const g = gate()
    const m = make({ code: async (n) => { if (n === 1) await g.wait; return json(tokens(n)) } })
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    arrive(`${m.redirect()}?code=first`)
    await waitFor(() => m.calls.some((u) => u.includes('grant_type=pkce')))
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    arrive(`${m.redirect()}?code=second`)
    await waitFor(async () => (await m.state()).account.signedIn)
    g.open()
    await settle(80)
    expect(await m.state()).toMatchObject({ signInEnd: null, signInPending: false, account: { signedIn: true } })
    expect((await m.auth.cloud.session.current()).accessToken).toBe('access-2')
  })
})
