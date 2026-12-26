// SPDX-License-Identifier: AGPL-3.0-only
// GH1: a provider that sends the person to its own home page after sign-in (instead of back to the authorize step) is resumed ONCE, in that tab, with the very same address; if that does not help the sign-in card
// says what to do. Plain Node: a stand-in provider (a sign-in page that keeps / drops / never returns the flow, and a foreign origin) drives a fake sign-in tab; the real loopback listener takes the final return.
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as core from '../../src/cloud'

const require = createRequire(import.meta.url)
const { createProfileAccount } = require('../../../../desktop/agent/cloud-auth.cjs')
const createCloudAuth = (o) => createProfileAccount(o, 'profile-1')
const ENV = { ACIRA_CLOUD_URL: 'http://127.0.0.1:54421', ACIRA_CLOUD_ANON_KEY: 'anon-fixture', ACIRA_AUTH_PROVIDERS: 'google,microsoft,github' }
const AUTH_CALLBACK = 'http://127.0.0.1:54421/auth/v1/callback'
const dirs = []
const autos = []
afterEach(() => { while (autos.length) autos.pop().dispose(); while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true }) })
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const goTrue = { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'user-1', email: 'jordan@example.com' } }
const box = { available: () => true, encrypt: (s) => 'v1:' + Buffer.from(s).reverse().toString('base64'), decrypt: (c) => Buffer.from(c.slice(3), 'base64').reverse().toString() }
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms = 4000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await settle(10) } throw new Error('timed out') }

const SETTLE = 120 // the stand-in's "idle long enough" (the product waits longer)

/**
 * The stand-in provider and its sign-in tab. The tab host answers `state` and `navigate` like the browser host; the provider decides what an address becomes:
 *   - signed out: its login page, which carries the flow inside an encoded return target (as real sign-in pages do);
 *   - signed in: its consent page, which carries the flow plainly.
 * `signInDrops(how)` is the person finishing the sign-in on the login page.
 */
function standIn({ failOpen = false, clock = Date.now } = {}) {
  const log = []
  const closedCbs = new Map()
  const tabs = new Map() // id -> { url, loading }
  const flowQuery = `redirect_uri=${encodeURIComponent(AUTH_CALLBACK)}&state=S1`
  const consent = `https://provider.example/oauth/authorize?${flowQuery}`
  const login = `https://provider.example/login?return_to=${encodeURIComponent(`/oauth/authorize?${flowQuery}`)}`
  let n = 0
  const firstProbe = new Map() // tab id + address -> when the probe first saw this page (the quiet clock of the page)
  const lastTyped = new Map() // tab id -> when the person last typed or clicked
  const api = {
    needs: new Set(), notReady: new Set(), unfocused: new Set(), hiddenTabs: new Set(), lastTyped,
    log, closedCbs, tabs, signedIn: false, afterResume: 'consent', consent, login,
    land(url) { return String(url).startsWith('http://127.0.0.1:54421/auth/v1/authorize') ? (api.signedIn ? (api.afterResume === 'home' ? 'https://provider.example/home' : consent) : login) : url },
    current: async () => 'panel-tab',
    open: async (a) => { if (failOpen) throw new Error('no window'); const tabId = `tab-${++n}`; log.push(['open', a.url, a.afterTabId]); tabs.set(tabId, { url: api.land(a.url), loading: false }); return { tabId } },
    select: async (id) => { log.push(['select', id]) },
    close: async (id) => { log.push(['close', id]); tabs.delete(id) },
    onClosed: (id, cb) => { closedCbs.set(id, cb); return () => closedCbs.delete(id) },
    state: async (id) => { const t = tabs.get(id); return t ? { url: t.url, loading: t.loading } : null },
    navigate: async (id, url) => { log.push(['navigate', id, url]); const t = tabs.get(id); if (t) t.url = api.land(url) },
    /** GH2: what the host's in-tab probe answers: does the page still wait for the person (api.needs holds such addresses), how long has the person been quiet, did the document finish loading */
    probe: async (id) => {
      const t = tabs.get(id)
      if (!t) return null
      const key = id + ' ' + t.url
      if (!firstProbe.has(key)) firstProbe.set(key, clock())
      const quietSince = Math.max(firstProbe.get(key), lastTyped.get(id) ?? 0)
      return { needsPerson: api.needs.has(t.url) || api.unfocused.has(id) || api.hiddenTabs.has(id), quietMs: clock() - quietSince, ready: !t.loading && !api.notReady.has(t.url) }
    },
    /** the person types / clicks in the tab */
    typed(id) { lastTyped.set(id, clock()) },
    /** the person signs in on the provider's login page and the provider sends them to `to` */
    signInThen(id, to) { api.signedIn = true; tabs.get(id).url = to },
  }
  return api
}

function make(tabs, extra = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'acira-gh1-'))
  dirs.push(dir)
  const pushed = []
  const fetchImpl = async (input) => {
    const url = typeof input === 'string' ? input : input.href
    if (url.includes('grant_type=pkce')) return json(goTrue)
    if (/\/functions\/v1\/entitlements/.test(url)) return json({ account: { signedIn: true, userId: 'user-1', plan: 'free', status: 'none', creditsTotalMicro: 0, creditsUsedMicro: 0 }, entitlements: { includedAi: false, maxParallelWorkers: 1, schedules: true, phone: false, externalAgents: false }, models: { allowlist: [], default: '' }, serverTime: Date.now() })
    return json({}, 404)
  }
  const auth = createCloudAuth({ core, userDataDir: dir, secretBox: box, shell: { openExternal: () => undefined }, env: ENV, fetchImpl, onChange: (s) => pushed.push(s), log: { warn: () => undefined }, signInTab: tabs, tabWatchMs: 10, resumeSettleMs: SETTLE, ...extra })
  autos.push(auth)
  return { auth, pushed, h: auth.ipcHandlers() }
}
const redirectOf = (url) => new URL(url).searchParams.get('redirect_to')
const navigations = (tabs) => tabs.log.filter((l) => l[0] === 'navigate')

describe('GH1: a provider that does not send the person back to the authorize step', () => {
  it('the sign-in page keeps the return target: works the first time, nothing is resumed', async () => {
    const tabs = standIn()
    const m = make(tabs)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    const open = tabs.log.find((l) => l[0] === 'open')
    expect(tabs.tabs.get('tab-1').url).toBe(tabs.login)
    tabs.signInThen('tab-1', tabs.consent) // signed in, straight on to the authorize step
    await settle(SETTLE * 3) // long enough to be "idle" on the consent page many times over
    expect(navigations(tabs)).toEqual([])
    expect((await fetch(`${redirectOf(open[1])}?code=fixture-code`)).status).toBe(200)
    await waitFor(async () => (await m.h['account.state']()).account.signedIn)
    expect(m.auth.state().signInHint).toBe(null)
  })

  it('the sign-in page drops the return target: the same authorize address is loaded ONCE in that tab and the sign-in completes', async () => {
    const tabs = standIn()
    const m = make(tabs)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    const open = tabs.log.find((l) => l[0] === 'open')
    await settle(SETTLE * 2) // sitting on the login page: carries the flow, never resumed
    expect(navigations(tabs)).toEqual([])
    tabs.signInThen('tab-1', 'https://provider.example/home') // GitHub-style: logged in, sent to its own home page
    await waitFor(() => navigations(tabs).length === 1)
    expect(navigations(tabs)[0]).toEqual(['navigate', 'tab-1', open[1]]) // byte-equal to the first address, in the same tab
    expect(tabs.tabs.get('tab-1').url).toBe(tabs.consent) // now signed in: straight to the authorize step
    await settle(SETTLE * 3)
    expect(navigations(tabs)).toHaveLength(1) // never again
    expect((await fetch(`${redirectOf(open[1])}?code=fixture-code`)).status).toBe(200)
    await waitFor(async () => (await m.h['account.state']()).account.signedIn)
    expect(m.auth.state().signInHint).toBe(null)
    expect(tabs.log.filter((l) => l[0] === 'open')).toHaveLength(1) // no second tab, no second flow
  })

  it('a provider that never returns: ONE resume, then one plain sentence for the card; the attempt stays alive and Continue starts it again', async () => {
    const tabs = standIn()
    tabs.afterResume = 'home' // even signed in, the provider keeps sending the person to its home page
    const m = make(tabs)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    await settle(60) // the login page is seen first
    tabs.signInThen('tab-1', 'https://provider.example/home')
    await waitFor(() => m.auth.state().signInHint === 'press_continue')
    expect(navigations(tabs)).toHaveLength(1)
    await settle(SETTLE * 4)
    expect(navigations(tabs)).toHaveLength(1) // no loop
    expect(m.auth.state().signInPending).toBe(true) // the person can still finish by hand in that tab
    expect(m.pushed.some((s) => s.signInHint === 'press_continue')).toBe(true) // the card is told
    // "Continue": a new attempt, a new tab, a new hint-free state
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    expect(tabs.log.filter((l) => l[0] === 'open')).toHaveLength(2)
    expect(m.auth.state().signInHint).toBe(null)
  })

  it('a foreign origin never triggers the resume (the person went elsewhere, or the provider hopped to another site)', async () => {
    const tabs = standIn()
    const m = make(tabs)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    await settle(SETTLE) // the login page was seen: the flow is known
    tabs.signInThen('tab-1', 'https://other.example/home')
    await settle(SETTLE * 4)
    expect(navigations(tabs)).toEqual([])
    expect(m.auth.state().signInHint).toBe(null)
    expect(m.auth.state().signInPending).toBe(true)
  })

  it('a page of the provider\'s origin that never showed the flow is not resumed (nothing to resume: the person may be on any page)', async () => {
    const tabs = standIn()
    tabs.afterResume = 'home'
    tabs.signedIn = true
    const m = make(tabs)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    expect(tabs.tabs.get('tab-1').url).toBe('https://provider.example/home') // the first page the provider shows does not carry the flow
    await settle(SETTLE * 4)
    expect(navigations(tabs)).toEqual([])
    expect(m.auth.state().signInHint).toBe(null)
  })

  it('a person who moves on is left alone: a new address restarts the wait, a visit to another site ends the safety net for good, Cancel ends the attempt', async () => {
    const tabs = standIn()
    const m = make(tabs)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    await settle(SETTLE)
    tabs.signInThen('tab-1', 'https://provider.example/home')
    // before the wait is over the person goes to another page of the same site: the wait starts again
    await settle(SETTLE / 2)
    tabs.tabs.get('tab-1').url = 'https://provider.example/settings'
    await settle(SETTLE / 2)
    expect(navigations(tabs)).toEqual([])
    // they go to another site and come back: never resumed afterwards
    tabs.tabs.get('tab-1').url = 'https://other.example/'
    await settle(SETTLE / 2)
    tabs.tabs.get('tab-1').url = 'https://provider.example/home'
    await settle(SETTLE * 4)
    expect(navigations(tabs)).toEqual([])
    // Cancel closes the tab: nothing is resumed afterwards
    await m.h['account.cancelSignIn']()
    await settle(SETTLE * 3)
    expect(navigations(tabs)).toEqual([])
  })

  it('a tab that is still loading is never resumed, and a host without state / navigate keeps the old behaviour', async () => {
    const tabs = standIn()
    const m = make(tabs)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    await settle(SETTLE)
    tabs.signInThen('tab-1', 'https://provider.example/home')
    tabs.tabs.get('tab-1').loading = true
    await settle(SETTLE * 4)
    expect(navigations(tabs)).toEqual([])
    const bare = standIn()
    delete bare.state
    delete bare.navigate
    const m2 = make(bare)
    await m2.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    bare.signInThen('tab-1', 'https://provider.example/home')
    await settle(SETTLE * 4)
    expect(navigations(bare)).toEqual([])
    expect(m2.auth.state().signInHint).toBe(null)
  })

  it('what the panel gets carries the hint and nothing of the flow (no state, no verifier, no address)', async () => {
    const tabs = standIn()
    tabs.afterResume = 'home'
    const m = make(tabs)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    await settle(60)
    tabs.signInThen('tab-1', 'https://provider.example/home')
    await waitFor(() => m.auth.state().signInHint === 'press_continue')
    const shown = JSON.stringify(m.auth.state())
    expect(shown).not.toMatch(/code_challenge|verifier|state=|redirect_to|authorize|provider\.example/)
  })
})

// GH2: the net acts only when the page is finished with the person. A fake clock moves "60 seconds" at once; the stand-in's probe says what the in-tab probe would.
const fakeClock = () => { let t = Date.now(); return { now: () => t, advance: (ms) => { t += ms } } }
const VERIFY = 'https://provider.example/verify' // a second step: a code field (not the flow's address)
const HOME = 'https://provider.example/home' // a home page (a search box in its header is not part of signing in: see the probe test)

describe('GH2: a page that still waits for the person is never reloaded', () => {
  it('a second-step page with a code field left idle 60 s is never reloaded; the sentence appears; after the code the provider lands on its home page: resumed once, completes', async () => {
    const clock = fakeClock()
    const tabs = standIn({ clock: clock.now })
    tabs.needs.add(VERIFY)
    const m = make(tabs, { now: clock.now, hintAfterMs: 60_000 })
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    const open = tabs.log.find((l) => l[0] === 'open')
    await settle(60) // the login page is seen first
    tabs.signInThen('tab-1', VERIFY)
    await settle(60)
    for (let i = 0; i < 6; i++) { clock.advance(10_000); await settle(40) } // 60 s of an e-mailed code that has not come yet
    expect(navigations(tabs)).toEqual([])
    expect(tabs.tabs.get('tab-1').url).toBe(VERIFY)
    await waitFor(() => m.auth.state().signInHint === 'press_continue') // whatever the page shows, the card says what to do
    // the person types the code and submits; the provider lands on its home page
    tabs.typed('tab-1')
    tabs.tabs.get('tab-1').url = HOME
    await settle(60)
    clock.advance(SETTLE + 20); await settle(60) // quiet and finished for the settle time...
    clock.advance(SETTLE + 20)
    await waitFor(() => navigations(tabs).length === 1)
    expect(navigations(tabs)[0]).toEqual(['navigate', 'tab-1', open[1]])
    await settle(300)
    expect(navigations(tabs)).toHaveLength(1) // once
    expect((await fetch(`${redirectOf(open[1])}?code=fixture-code`)).status).toBe(200)
    await waitFor(async () => (await m.h['account.state']()).account.signedIn)
  })

  it('a home page is resumed only after the person has been quiet for the settle time; typing or clicking restarts the quiet', async () => {
    const tabs = standIn()
    const m = make(tabs)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    await settle(60)
    tabs.signInThen('tab-1', HOME)
    for (let i = 0; i < 12; i++) { tabs.typed('tab-1'); await settle(SETTLE / 4) } // typing for about 1.5 settle times
    expect(navigations(tabs)).toEqual([])
    await waitFor(() => navigations(tabs).length === 1) // quiet now
  })

  it('a document that has not finished loading is not resumed, and neither is a page whose field is still visible', async () => {
    const tabs = standIn()
    tabs.needs.add(HOME) // a page that keeps a field the person could fill (also what a page hiding a fake field looks like to the net)
    const m = make(tabs)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    await settle(60)
    tabs.signInThen('tab-1', HOME)
    await settle(SETTLE * 4)
    expect(navigations(tabs)).toEqual([])
    tabs.needs.delete(HOME)
    tabs.notReady.add(HOME) // finished with the person, but the document is still loading
    await settle(SETTLE * 4)
    expect(navigations(tabs)).toEqual([])
    tabs.notReady.delete(HOME)
    await waitFor(() => navigations(tabs).length === 1)
  })

  it('a host that cannot probe never resumes (nothing is known about the page), but still tells the person what to do after the long wait', async () => {
    const clock = fakeClock()
    const tabs = standIn({ clock: clock.now })
    delete tabs.probe
    const m = make(tabs, { now: clock.now, hintAfterMs: 60_000 })
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    await settle(60)
    tabs.signInThen('tab-1', HOME)
    await settle(SETTLE * 3)
    expect(navigations(tabs)).toEqual([])
    expect(m.auth.state().signInHint).toBe(null) // not yet
    clock.advance(61_000)
    await waitFor(() => m.auth.state().signInHint === 'press_continue')
    expect(navigations(tabs)).toEqual([])
  })

  it('the sentence needs the long wait on one page: a page that changes restarts it', async () => {
    const clock = fakeClock()
    const tabs = standIn({ clock: clock.now })
    tabs.needs.add(VERIFY)
    const m = make(tabs, { now: clock.now, hintAfterMs: 60_000 })
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    await settle(60)
    tabs.signInThen('tab-1', VERIFY)
    clock.advance(40_000); await settle(80)
    tabs.tabs.get('tab-1').url = VERIFY + '?again=1' // the provider shows the step again: progress
    tabs.needs.add(VERIFY + '?again=1')
    await settle(80) // the net sees the new page
    clock.advance(40_000); await settle(120)
    expect(m.auth.state().signInHint).toBe(null)
    clock.advance(25_000)
    await waitFor(() => m.auth.state().signInHint === 'press_continue')
    expect(navigations(tabs)).toEqual([])
  })
})

// GH3: a security-key / passkey step shows no field and gets no input in the page while the operating system's dialog has the focus: a document that is hidden or has no focus still needs the person, and the quiet
// wait for a page with no field is 25 s (the default; the rows above pass their own short settle time).
describe('GH3: a page that is hidden or has lost focus is never reloaded', () => {
  it('a page that lost focus for 40 s is never reloaded; when focus returns the 25 s quiet starts again and then it is resumed once', async () => {
    const clock = fakeClock()
    const tabs = standIn({ clock: clock.now })
    const m = make(tabs, { now: clock.now, resumeSettleMs: undefined, hintAfterMs: 60_000 }) // the product's default settle time
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    const open = tabs.log.find((l) => l[0] === 'open')
    await settle(60) // the login page is seen first
    tabs.unfocused.add('tab-1') // the person presses the key in the system dialog
    tabs.signInThen('tab-1', HOME) // the provider's next page: no field, nothing in its address
    await settle(60)
    for (let i = 0; i < 4; i++) { clock.advance(10_000); await settle(40) } // 40 s
    expect(navigations(tabs)).toEqual([])
    expect(m.auth.state().signInHint).toBe(null) // not yet the long wait
    tabs.unfocused.delete('tab-1') // focus returns
    await settle(60)
    clock.advance(24_000); await settle(80)
    expect(navigations(tabs)).toEqual([]) // 24 s of quiet is not 25 s
    clock.advance(2_000)
    await waitFor(() => navigations(tabs).length === 1)
    expect(navigations(tabs)[0]).toEqual(['navigate', 'tab-1', open[1]])
    await settle(300)
    expect(navigations(tabs)).toHaveLength(1)
    expect((await fetch(`${redirectOf(open[1])}?code=fixture-code`)).status).toBe(200)
    await waitFor(async () => (await m.h['account.state']()).account.signedIn)
  })

  it('a hidden tab (another tab is in front) never resumes; the sentence still comes after the long wait', async () => {
    const clock = fakeClock()
    const tabs = standIn({ clock: clock.now })
    const m = make(tabs, { now: clock.now, resumeSettleMs: undefined, hintAfterMs: 60_000 })
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    await settle(60)
    tabs.hiddenTabs.add('tab-1')
    tabs.signInThen('tab-1', HOME)
    await settle(60)
    for (let i = 0; i < 5; i++) { clock.advance(20_000); await settle(40) } // 100 s
    expect(navigations(tabs)).toEqual([])
    await waitFor(() => m.auth.state().signInHint === 'press_continue')
    expect(navigations(tabs)).toEqual([])
  })
})
