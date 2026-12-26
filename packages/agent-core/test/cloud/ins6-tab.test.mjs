// SPDX-License-Identifier: AGPL-3.0-only
// INS6: a provider's sign-in page opens in an ordinary foreground tab of the person's own Acira window (the host's personTabs: no claim, no lease), closes by itself when the loopback return fires and gives focus
// back; closing the tab / Cancel ends the attempt; "Use my other browser instead" is the system browser. Plain Node with a fake tab host and a fake network.
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as core from '../../src/cloud'

const require = createRequire(import.meta.url)
// ACCT3 (13 Dec 2026): the single-account object these tests exercise is now ONE PROFILE'S account (createProfileAccount); the app-wide registry (createCloudAuth) is tested in acct3-profiles.test.mjs. Its session file is cloud-session/<profile>.json.
const { createProfileAccount } = require('../../../../desktop/agent/cloud-auth.cjs')
const createCloudAuth = (o) => createProfileAccount(o, 'profile-1')
const ENV = { ACIRA_CLOUD_URL: 'http://127.0.0.1:54421', ACIRA_CLOUD_ANON_KEY: 'anon-fixture', ACIRA_AUTH_PROVIDERS: 'google,microsoft,github' }
const dirs = []
const autos = []
afterEach(() => { while (autos.length) autos.pop().dispose(); while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true }) })
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const goTrue = { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'user-1', email: 'jordan@example.com' } }
const box = { available: () => true, encrypt: (s) => 'v1:' + Buffer.from(s).reverse().toString('base64'), decrypt: (c) => Buffer.from(c.slice(3), 'base64').reverse().toString() }
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms = 3000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await settle(10) } throw new Error('timed out') }

function fakeTabs({ failOpen = false } = {}) {
  const log = []
  const closedCbs = new Map()
  let n = 0
  return {
    log, closedCbs,
    current: async () => 'panel-tab',
    open: async (a) => { if (failOpen) throw new Error('no window'); const tabId = `tab-${++n}`; log.push(['open', a.url, a.afterTabId]); return { tabId } },
    select: async (id) => { log.push(['select', id]) },
    close: async (id) => { log.push(['close', id]) },
    onClosed: (id, cb) => { closedCbs.set(id, cb); return () => closedCbs.delete(id) },
  }
}

function make(tabs, extra = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'acira-ins6-'))
  dirs.push(dir)
  const external = []
  const pushed = []
  const fetchImpl = async (input) => {
    const url = typeof input === 'string' ? input : input.href
    if (url.includes('grant_type=pkce')) return json(goTrue)
    if (/\/functions\/v1\/entitlements/.test(url)) return json({ account: { signedIn: true, userId: 'user-1', plan: 'free', status: 'none', creditsTotalMicro: 0, creditsUsedMicro: 0 }, entitlements: { includedAi: false, maxParallelWorkers: 1, schedules: true, phone: false, externalAgents: false }, models: { allowlist: [], default: '' }, serverTime: Date.now() })
    return json({}, 404)
  }
  const auth = createCloudAuth({ core, userDataDir: dir, secretBox: box, shell: { openExternal: (u) => { external.push(u) } }, env: ENV, fetchImpl, onChange: (s) => pushed.push(s), log: { warn: () => undefined }, signInTab: tabs, tabWatchMs: 20, ...extra })
  autos.push(auth)
  return { auth, external, pushed, h: auth.ipcHandlers() }
}
const redirectOf = (url) => new URL(url).searchParams.get('redirect_to')

describe('INS6: provider sign-in in an Acira foreground tab', () => {
  it('opens the authorise address in an ordinary tab next to the panel\'s tab, not in the system browser', async () => {
    const tabs = fakeTabs()
    const m = make(tabs)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    const open = tabs.log.find((l) => l[0] === 'open')
    expect(open[1]).toMatch(/\/auth\/v1\/authorize\?.*provider=google/)
    expect(open[2]).toBe('panel-tab')
    expect(m.external).toEqual([])
    expect((await m.h['account.state']()).signInPending).toBe(true)
    expect(m.auth.state().signInTab).toBe(true)
  })

  it('the loopback return closes that tab and gives focus back to the panel\'s tab', async () => {
    const tabs = fakeTabs()
    const m = make(tabs)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'github' })
    const redirect = redirectOf(tabs.log.find((l) => l[0] === 'open')[1])
    expect((await fetch(`${redirect}?code=fixture-code`)).status).toBe(200)
    await waitFor(() => tabs.log.some((l) => l[0] === 'close'))
    expect(tabs.log.slice(-2)).toEqual([['close', 'tab-1'], ['select', 'panel-tab']])
    await waitFor(async () => (await m.h['account.state']()).account.signedIn)
    expect(m.auth.state().signInTab).toBe(false)
  })

  it('the person closing the sign-in tab ends the attempt: listener stopped, state discarded, outcome "cancelled"', async () => {
    const tabs = fakeTabs()
    const m = make(tabs)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    const redirect = redirectOf(tabs.log.find((l) => l[0] === 'open')[1])
    tabs.closedCbs.get('tab-1')()
    await waitFor(async () => (await m.h['account.state']()).signInPending === false)
    await waitFor(() => m.auth.state().signInEnd === 'cancelled')
    await expect(fetch(`${redirect}?code=late`)).rejects.toBeTruthy() // the listener is gone
    expect((await m.h['account.state']()).account.signedIn).toBe(false)
  })

  it('Cancel closes the tab and returns focus', async () => {
    const tabs = fakeTabs()
    const m = make(tabs)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'microsoft' })
    await m.h['account.cancelSignIn']()
    expect(tabs.log.slice(-2)).toEqual([['close', 'tab-1'], ['select', 'panel-tab']])
    expect(m.auth.state().signInPending).toBe(false)
  })

  it('"Back to that tab" selects the sign-in tab; with no tab it says no', async () => {
    const tabs = fakeTabs()
    const m = make(tabs)
    expect(await m.auth.focusSignInTab()).toBe(false)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    expect(await m.auth.focusSignInTab()).toBe(true)
    expect(tabs.log.at(-1)).toEqual(['select', 'tab-1'])
  })

  it('"Use my other browser instead" (via system) closes the tab and opens the system browser with the same kind of address', async () => {
    const tabs = fakeTabs()
    const m = make(tabs)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google', via: 'system' })
    expect(tabs.log.some((l) => l[0] === 'close' && l[1] === 'tab-1')).toBe(true)
    expect(m.external).toHaveLength(1)
    expect(m.external[0]).toMatch(/\/auth\/v1\/authorize\?.*provider=google/)
    expect(tabs.log.filter((l) => l[0] === 'open')).toHaveLength(1)
  })

  it('a window that cannot open a tab falls back to the system browser', async () => {
    const tabs = fakeTabs({ failOpen: true })
    const m = make(tabs)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    expect(m.external).toHaveLength(1)
  })

  it('a build without a tab host keeps the system browser', async () => {
    const m = make(null)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    expect(m.external).toHaveLength(1)
  })

  it('only tab opening is used (no claim, no lease, nothing attached): the port has no other verbs', async () => {
    const tabs = fakeTabs()
    const m = make(tabs)
    await m.h['account.signIn']({ kind: 'oauth', provider: 'google' })
    tabs.closedCbs.get('tab-1')()
    expect(new Set(tabs.log.map((l) => l[0]))).toEqual(new Set(['open']))
  })
})
