// SPDX-License-Identifier: AGPL-3.0-only
// PAY3: Stripe's payment pages open in an ordinary Acira tab of the person (no claim, no lease); the return address or closing the tab ends the wait. Plain Node, fake tab host and fake network.
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as core from '../../src/cloud'

const require = createRequire(import.meta.url)
const { createProfileAccount } = require('../../../../desktop/agent/cloud-auth.cjs')
const ENV = { ACIRA_CLOUD_URL: 'http://127.0.0.1:54421', ACIRA_CLOUD_ANON_KEY: 'anon-fixture', ACIRA_AUTH_PROVIDERS: 'github' }
const PAGE = 'https://checkout.stripe.com/c/pay/cs_1'
const dirs = []
const autos = []
afterEach(() => { while (autos.length) autos.pop().dispose(); while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true }) })
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const goTrue = { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'user-1', email: 'jordan@example.com' } }
const box = { available: () => true, encrypt: (s) => 'v1:' + Buffer.from(s).reverse().toString('base64'), decrypt: (c) => Buffer.from(c.slice(3), 'base64').reverse().toString() }
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms = 3000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await settle(10) } throw new Error('timed out') }

async function signedIn() {
  const dir = mkdtempSync(path.join(tmpdir(), 'acira-pay3-'))
  dirs.push(dir)
  const log = []
  const closed = new Map()
  const urls = new Map()
  let n = 0
  const tabs = {
    current: async () => 'panel-tab',
    open: async (a) => { const tabId = `tab-${++n}`; log.push(['open', a.url]); urls.set(tabId, a.url); return { tabId } },
    select: async () => undefined,
    close: async (id) => { log.push(['close', id]) },
    onClosed: (id, cb) => { closed.set(id, cb); return () => closed.delete(id) },
    state: async (id) => (urls.has(id) ? { url: urls.get(id), loading: false } : null),
    navigate: async () => undefined,
  }
  const external = []
  const fetchImpl = async (input) => {
    const url = typeof input === 'string' ? input : input.href
    if (url.includes('grant_type=pkce')) return json(goTrue)
    if (url.includes('/stripe-checkout')) return json({ url: PAGE })
    if (url.includes('/entitlements')) return json({ account: { signedIn: true, userId: 'user-1', plan: 'free', status: 'none', creditsTotalMicro: 0, creditsUsedMicro: 0 }, entitlements: { includedAi: false, maxParallelWorkers: 1 }, billing: { subscribedPlan: 'free', plansAvailable: ['plus', 'pro'] } })
    return json({}, 404)
  }
  const auth = createProfileAccount({ core, userDataDir: dir, secretBox: box, shell: { openExternal: (u) => { external.push(u) } }, env: ENV, fetchImpl, onChange: () => undefined, log: { warn: () => undefined }, signInTab: tabs, tabWatchMs: 10 }, 'profile-1')
  autos.push(auth)
  const h = auth.ipcHandlers()
  await h['account.signIn']({ kind: 'oauth', provider: 'github' })
  const redirect = new URL(log.find((l) => l[0] === 'open')[1]).searchParams.get('redirect_to')
  await fetch(`${redirect}?code=fixture-code`)
  await waitFor(async () => (await h['account.state']()).account.signedIn)
  await waitFor(() => log.some((l) => l[0] === 'close'))
  log.length = 0
  return { h, log, closed, urls, external, payment: async () => (await h['account.state']()).payment }
}

describe('PAY3: the payment page in an Acira tab', () => {
  it('opens checkout in an ordinary tab, not the system browser', async () => {
    const m = await signedIn()
    await m.h['account.upgrade']({ plan: 'plus' })
    expect(m.log).toEqual([['open', PAGE]])
    expect(m.external).toEqual([])
    expect(await m.payment()).toMatchObject({ plan: 'plus' })
  })

  it('closing the tab checks with the server and ends the wait "closed"', async () => {
    const m = await signedIn()
    await m.h['account.upgrade']({ plan: 'plus' })
    const [, cb] = [...m.closed].at(-1)
    vi.useFakeTimers()
    try {
      cb()
      // the second look comes after the server's 20 s window: nothing is ended before it
      await vi.advanceTimersByTimeAsync(5_000)
      expect((await m.payment()).ended).toBeUndefined()
      await vi.advanceTimersByTimeAsync(20_000)
      expect((await m.payment()).ended).toBe('closed')
    } finally {
      vi.useRealTimers()
    }
  })

  it('the cancel return address is noticed once; the tab stays open', async () => {
    const m = await signedIn()
    await m.h['account.upgrade']({ plan: 'plus' })
    const id = [...m.urls.keys()].at(-1)
    m.urls.set(id, 'http://127.0.0.1:54421/functions/v1/billing-return?status=cancelled')
    await waitFor(() => !m.closed.has(id))
    expect(m.log.filter((l) => l[0] === 'close')).toEqual([])
  })
})
