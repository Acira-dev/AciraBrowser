// SPDX-License-Identifier: AGPL-3.0-only
// PAY5: what the panel needs from the shell: what kind of payment page is open and when the person came back from it, "Open the tab" (the same tab), "Cancel" (the wait ends) and the server's
// refusal code on the composed core's account.upgrade. Plain Node, fake tab host and fake network.
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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
  const dir = mkdtempSync(path.join(tmpdir(), 'acira-pay5-'))
  dirs.push(dir)
  const log = []
  const closed = new Map()
  let n = 0
  const tabs = {
    current: async () => 'panel-tab',
    open: async (a) => { const tabId = `tab-${++n}`; log.push(['open', a.url]); return { tabId } },
    select: async (id) => { log.push(['select', id]) },
    close: async (id) => { log.push(['close', id]) },
    onClosed: (id, cb) => { closed.set(id, cb); return () => closed.delete(id) },
    state: async () => null,
    navigate: async () => undefined,
  }
  const fetchImpl = async (input) => {
    const url = typeof input === 'string' ? input : input.href
    if (url.includes('grant_type=pkce')) return json(goTrue)
    if (url.includes('/stripe-checkout')) return json({ url: PAGE })
    if (url.includes('/entitlements')) return json({ account: { signedIn: true, userId: 'user-1', plan: 'free', status: 'none', creditsTotalMicro: 0, creditsUsedMicro: 0 }, entitlements: { includedAi: false, maxParallelWorkers: 1 }, billing: { subscribedPlan: 'free', status: 'none', cancelAtPeriodEnd: false, canManageBilling: false, plansAvailable: ['plus', 'pro'] }, plans: { plus: { limits: { credits: 10000, devices: 3, helpers: 2, schedules: null } } } })
    return json({}, 404)
  }
  const auth = createProfileAccount({ core, userDataDir: dir, secretBox: box, shell: { openExternal: () => undefined }, env: ENV, fetchImpl, onChange: () => undefined, log: { warn: () => undefined }, signInTab: tabs, tabWatchMs: 20 })
  autos.push(auth)
  const h = auth.ipcHandlers()
  await h['account.signIn']({ kind: 'oauth', provider: 'github' })
  const redirect = new URL(log.find((l) => l[0] === 'open')[1]).searchParams.get('redirect_to')
  await fetch(`${redirect}?code=fixture-code`)
  await waitFor(async () => (await h['account.state']()).account.signedIn)
  await waitFor(() => log.some((l) => l[0] === 'close'))
  log.length = 0
  return { auth, h, log, state: () => h['account.state']() }
}

describe('PAY5: the payment wait the panel reads', () => {
  it('plans reach the panel, and a checkout wait is not marked as the billing page', async () => {
    const m = await signedIn()
    await m.h['account.upgrade']({ plan: 'plus' })
    const s = await m.state()
    expect(s.plans.plus.limits.credits).toBe(10000)
    expect(s.payment).toMatchObject({ plan: 'plus' })
    expect(s.payment.kind).toBeUndefined()
  })
  it('"Open the tab" selects the tab that is already open; with none it says no', async () => {
    const m = await signedIn()
    expect(await m.auth.focusCheckout()).toBe(false)
    await m.h['account.upgrade']({ plan: 'plus' })
    m.log.length = 0
    expect(await m.auth.focusCheckout()).toBe(true)
    expect(m.log.map((l) => l[0])).toEqual(['select'])
  })
  it('"Cancel" ends the wait and leaves the tab alone', async () => {
    const m = await signedIn()
    await m.h['account.upgrade']({ plan: 'plus' })
    m.log.length = 0
    m.auth.cancelCheckout()
    expect((await m.state()).payment).toBeUndefined()
    expect(m.log).toEqual([])
  })
})

describe('PAY5: the return from the payment page', () => {
  it('a success return is stamped, the wait goes on', async () => {
    const m = await signedIn()
    await m.h['account.upgrade']({ plan: 'plus' })
    await m.auth.cloud.paymentReturned('success')
    const p = (await m.state()).payment
    expect(p.returnedAt).toBeGreaterThanOrEqual(p.since)
    expect(p.ended).toBeUndefined()
  })
})
