// SPDX-License-Identifier: AGPL-3.0-only
// desktop/agent/cloud-auth.cjs: the Electron-side wiring, run in plain Node with a fake SecretBox,
// a fake shell and a fake network (the real cloud client from src/cloud does the work).
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as core from '../../src/cloud'

const require = createRequire(import.meta.url)
// ACCT3 (13 Dec 2026): the single-account object these tests exercise is now ONE PROFILE'S account (createProfileAccount); the app-wide registry (createCloudAuth) is tested in acct3-profiles.test.mjs. Its session file is cloud-session/<profile>.json.
const { createProfileAccount, readEnvFile } = require('../../../../desktop/agent/cloud-auth.cjs')
const createCloudAuth = (o) => createProfileAccount(o, 'profile-1')

const ENV = { ACIRA_CLOUD_URL: 'http://127.0.0.1:54421', ACIRA_CLOUD_ANON_KEY: 'anon-fixture' }
const dirs = []
afterEach(() => { while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true }) })
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'acira-cloud-auth-')); dirs.push(d); return d }

/** Reversible "encryption" good enough to prove plaintext never reaches the disk. */
const box = (available = true) => ({
  available: () => available,
  encrypt: (s) => 'v1:' + Buffer.from(s, 'utf8').reverse().toString('base64'),
  decrypt: (c) => { if (!c.startsWith('v1:')) throw new Error('bad'); return Buffer.from(c.slice(3), 'base64').reverse().toString('utf8') },
})

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const goTrue = (n) => ({ access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'user-1', email: 'jordan@example.com' } })
const entitlements = (plan = 'pro') => ({
  account: { signedIn: true, userId: 'user-1', emailMasked: 'j***@example.com', plan, status: plan === 'free' ? 'none' : 'active', periodEnd: Date.now() + 86_400_000, creditsTotalMicro: plan === 'free' ? 0 : 15_000_000, creditsUsedMicro: 0, offline: false },
  entitlements: { includedAi: plan !== 'free', maxParallelWorkers: plan === 'free' ? 1 : 3, schedules: plan !== 'free', phone: plan !== 'free', externalAgents: plan !== 'free' },
  credits: { totalMicro: plan === 'free' ? 0 : 15_000_000, usedMicro: 0, reservedMicro: 0, remainingMicro: plan === 'free' ? 0 : 15_000_000, periodStart: Date.now() - 86_400_000, periodEnd: Date.now() + 86_400_000 },
  billing: { subscribedPlan: plan, cancelAtPeriodEnd: false, canManageBilling: plan !== 'free', plansAvailable: ['pro', 'team'] },
  models: { allowlist: ['anthropic/claude-sonnet-4.5'], default: 'anthropic/claude-sonnet-4.5' },
  serverTime: Date.now(),
})

function net(over = {}) {
  const calls = []
  const fn = async (input, init) => {
    const url = typeof input === 'string' ? input : input.href
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body, headers: Object.fromEntries(new Headers(init?.headers)) })
    if (over.handler) { const r = await over.handler(url, init); if (r) return r }
    if (url.includes('/auth/v1/otp')) return json({})
    if (url.includes('grant_type=pkce')) return json(goTrue(1))
    if (url.includes('grant_type=refresh_token')) return json(goTrue(2))
    if (url.includes('/auth/v1/logout')) return new Response(null, { status: 204 })
    if (/\/functions\/v1\/entitlements(\?|$)/.test(url)) return json(entitlements(over.plan))
    if (url.endsWith('/functions/v1/stripe-checkout')) return json({ url: over.checkoutUrl ?? 'https://checkout.stripe.com/c/pay/cs_1', id: 'cs_1' })
    if (url.endsWith('/functions/v1/stripe-portal')) return json({ url: 'https://billing.stripe.com/p/1' })
    return json({}, 404)
  }
  return Object.assign(fn, { calls })
}

function make(o = {}) {
  const userDataDir = o.userDataDir ?? tmp()
  const opened = []
  const pushed = []
  const fetchImpl = o.fetchImpl ?? net(o.net)
  const warnings = []
  const auth = createCloudAuth({
    core: o.core ?? core, userDataDir, secretBox: o.secretBox ?? box(), shell: { openExternal: (u) => { opened.push(u) } },
    env: o.env ?? ENV, devEnvFile: o.devEnvFile, configFile: o.configFile, fetchImpl, onChange: (s) => pushed.push(s), log: { warn: (...a) => warnings.push(a.join(' ')) },
  })
  return { auth, userDataDir, opened, pushed, fetchImpl, warnings, handlers: auth.ipcHandlers() }
}

const settle = () => new Promise((r) => setTimeout(r, 30))
const get = async (url) => (await fetch(url)).status
async function waitFor(fn, ms = 2000) {
  const end = Date.now() + ms
  while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 10)) }
  throw new Error('timed out')
}

describe('offline mode (no cloud config)', () => {
  it('every method still answers: Free, offline, no providers, plain error on sign-in', async () => {
    const { auth, handlers } = make({ env: {} })
    expect(auth.configured).toBe(false)
    const s = await handlers['account.state']()
    expect(s).toMatchObject({ account: { signedIn: false, plan: 'free', offline: true }, entitlements: { includedAi: false, maxParallelWorkers: 1 }, signInPending: false, authProviders: [] })
    expect(await handlers['account.refresh']({ force: true })).toMatchObject({ account: { offline: true } })
    await expect(handlers['account.signIn']({ kind: 'email', email: 'a@b.co' })).rejects.toThrow(/^OFFLINE_MODE: Acira Cloud is not set up/)
    await expect(handlers['account.upgrade']({})).rejects.toThrow(/^OFFLINE_MODE:/)
    expect(await handlers['account.signOut']()).toEqual({ ok: true })
    expect(auth.providerEntries()).toEqual([])
    expect(() => auth.resolveProvider()).toThrow(/not set up/)
    expect(auth.entitlements()).toMatchObject({ includedAi: false, maxParallelWorkers: 1 })
    auth.start()
    auth.dispose()
  })

  it('an agent-core build without the cloud export degrades to offline instead of crashing', async () => {
    const { auth, handlers } = make({ core: {} })
    expect((await handlers['account.state']()).account.offline).toBe(true)
    expect(auth.configured).toBe(false)
  })

  it('refuses a config that points at the browser metrics project and runs offline', async () => {
    const { auth, warnings } = make({ env: { ACIRA_CLOUD_URL: 'https://kqioquxkyprnaupqocnx.supabase.co', ACIRA_CLOUD_ANON_KEY: 'k' } })
    expect(auth.configured).toBe(false)
    expect(warnings.join(' ')).toMatch(/metrics project/)
  })
})

describe('configuration sources', () => {
  it('reads only the cloud keys from a dev .env.local, never the model keys that live in the same file', () => {
    const dir = tmp()
    const file = path.join(dir, '.env.local')
    writeFileSync(file, ['OPENROUTER_API_KEY=sk-or-secret', 'GEMINI_API_KEY=AIza-secret', 'ACIRA_CLOUD_URL="http://127.0.0.1:54421"', 'export ACIRA_CLOUD_ANON_KEY=anon-from-file', '# comment', 'ACIRA_AUTH_PROVIDERS=google,github'].join('\n'))
    expect(readEnvFile(file, require('node:fs'))).toEqual({ ACIRA_CLOUD_URL: 'http://127.0.0.1:54421', ACIRA_CLOUD_ANON_KEY: 'anon-from-file', ACIRA_AUTH_PROVIDERS: 'google,github' })
    expect(readEnvFile(path.join(dir, 'missing'), require('node:fs'))).toEqual({})
  })

  it('process env beats the dev file, which beats the config file', async () => {
    const dir = tmp()
    const devEnvFile = path.join(dir, '.env.local')
    writeFileSync(devEnvFile, 'ACIRA_CLOUD_URL=http://127.0.0.1:1111\nACIRA_CLOUD_ANON_KEY=from-dev\n')
    const configFile = path.join(dir, 'cloud.json')
    writeFileSync(configFile, JSON.stringify({ url: 'http://127.0.0.1:2222', anonKey: 'sb_publishable_from_config' })) // F's schema only trusts a real-looking public key
    const f = net()
    const a = make({ env: { ACIRA_CLOUD_URL: 'http://127.0.0.1:3333' }, devEnvFile, configFile, fetchImpl: f })
    expect(a.auth.configured).toBe(true) // env URL + dev-file key
    await a.handlers['account.signIn']({ kind: 'email', email: 'a@b.co' }).catch(() => undefined)
    expect(f.calls[0].url.startsWith('http://127.0.0.1:3333/auth/v1/otp')).toBe(true)
    expect(f.calls[0].headers.apikey).toBe('from-dev')
    a.auth.dispose()
    const onlyConfig = make({ env: {}, configFile, fetchImpl: net() })
    expect(onlyConfig.auth.configured).toBe(true)
    onlyConfig.auth.dispose()
  })

  it('hands V\'s phone relay the cloud URL, anon key and the hosted phone page (env or config file), or null when offline', async () => {
    expect(make({ env: {} }).auth.phoneRelayConfig()).toBeNull()
    const dir = tmp()
    const configFile = path.join(dir, 'cloud.json')
    writeFileSync(configFile, JSON.stringify({ phonePageUrl: 'https://phone.example.com/p/' }))
    const fromFile = make({ env: ENV, configFile })
    expect(fromFile.auth.phoneRelayConfig()).toEqual({ url: 'http://127.0.0.1:54421', anonKey: 'anon-fixture', functionsUrl: 'http://127.0.0.1:54421/functions/v1', pageUrl: 'https://phone.example.com/p/' }) // functionsUrl: where phone push (phone-push.cjs) calls the project's functions
    const fromEnv = make({ env: { ...ENV, ACIRA_PHONE_PAGE_URL: 'https://phone.acira.app/' }, configFile })
    expect(fromEnv.auth.phoneRelayConfig().pageUrl).toBe('https://phone.acira.app/')
    // a page URL that is not https (and not this computer) is dropped; the relay config itself stays
    const bad = make({ env: { ...ENV, ACIRA_PHONE_PAGE_URL: 'http://evil.example.com/' } })
    expect(bad.auth.phoneRelayConfig()).toEqual({ url: 'http://127.0.0.1:54421', anonKey: 'anon-fixture', functionsUrl: 'http://127.0.0.1:54421/functions/v1' })
  })

  it('provider buttons can come from the packaged config file too', async () => {
    const dir = tmp()
    const configFile = path.join(dir, 'cloud.json')
    writeFileSync(configFile, JSON.stringify({ authProviders: ['github'] }))
    const { handlers, auth } = make({ env: ENV, configFile })
    expect((await handlers['account.state']()).authProviders).toEqual(['github'])
    auth.dispose()
    // F's public-config schema trusts a file only when EVERY value in it is valid: an unknown provider makes the whole file untrusted (nothing is used)
    writeFileSync(configFile, JSON.stringify({ authProviders: ['github', 'myspace'] }))
    const bad = make({ env: ENV, configFile })
    expect((await bad.handlers['account.state']()).authProviders).toEqual([])
    bad.auth.dispose()
  })

  it('offers provider buttons only for providers the build lists', async () => {
    const { handlers, auth } = make({ env: { ...ENV, ACIRA_AUTH_PROVIDERS: 'Google, myspace ,github' } })
    expect((await handlers['account.state']()).authProviders).toEqual(['google', 'github'])
    await expect(handlers['account.signIn']({ kind: 'oauth', provider: 'microsoft' })).rejects.toThrow(/^AUTH_FAILED: /)
    auth.dispose()
  })
})

describe('sign-in, storage and sign-out on this machine', () => {
  async function signInByEmail(m) {
    await m.handlers['account.signIn']({ kind: 'email', email: 'jordan@example.com' })
    const otp = m.fetchImpl.calls.find((c) => c.url.includes('/auth/v1/otp'))
    const redirect = new URL(otp.url).searchParams.get('redirect_to')
    expect(await get(`${redirect}?code=fixture-code`)).toBe(200)
    return redirect
  }

  it('e-mail link: waits for the click, then stores an ENCRYPTED session and shows the plan', async () => {
    const m = make({ net: { plan: 'pro' } })
    m.auth.start()
    await settle()
    expect((await m.handlers['account.state']()).account.signedIn).toBe(false)
    await signInByEmail(m)
    await waitFor(async () => (await m.handlers['account.state']()).account.signedIn)
    const s = await m.handlers['account.state']()
    expect(s.account).toMatchObject({ signedIn: true, plan: 'pro' })
    expect(s.signInPending).toBe(false)
    expect(m.pushed.some((p) => p.account.signedIn)).toBe(true) // pushed to the panel
    const file = path.join(m.userDataDir, 'acira-agent', 'cloud-session', 'profile-1.json')
    expect(existsSync(file)).toBe(true)
    const onDisk = readFileSync(file, 'utf8')
    expect(onDisk).not.toContain('access-1')
    expect(onDisk).not.toContain('refresh-1')
    expect(m.auth.providerEntries()).toEqual([expect.objectContaining({ id: 'acira-cloud', kind: 'acira' })])
    expect(m.auth.resolveProvider().provider.apiKey).toBe('acira-session')
    expect(m.auth.entitlements().maxParallelWorkers).toBe(3)
    m.auth.dispose()
  })

  it('shows the sign-in as pending while waiting, and Cancel ends it', async () => {
    const m = make()
    await m.handlers['account.signIn']({ kind: 'email', email: 'jordan@example.com' })
    expect((await m.handlers['account.state']()).signInPending).toBe(true)
    await m.handlers['account.cancelSignIn']()
    await waitFor(async () => !(await m.handlers['account.state']()).signInPending)
    m.auth.dispose()
  })

  it('a restart finds the session again (no sign-in) and refreshes the plan', async () => {
    const first = make()
    await signInByEmail(first)
    await waitFor(async () => (await first.handlers['account.state']()).account.signedIn)
    first.auth.dispose()
    const second = make({ userDataDir: first.userDataDir })
    second.auth.start()
    await waitFor(async () => (await second.handlers['account.state']()).account.plan === 'pro')
    expect((await second.handlers['account.state']()).account.signedIn).toBe(true)
    second.auth.dispose()
  })

  it('without OS encryption the session stays in memory: nothing is written, a restart signs out', async () => {
    const first = make({ secretBox: box(false) })
    await signInByEmail(first)
    await waitFor(async () => (await first.handlers['account.state']()).account.signedIn)
    expect(existsSync(path.join(first.userDataDir, 'acira-agent', 'cloud-session', 'profile-1.json'))).toBe(false)
    first.auth.dispose()
    const second = make({ userDataDir: first.userDataDir, secretBox: box(false) })
    await second.handlers['account.refresh']({ force: true })
    expect((await second.handlers['account.state']()).account.signedIn).toBe(false)
  })

  it('a session file that cannot be decrypted is deleted and the person is simply signed out', async () => {
    const userDataDir = tmp()
    const file = path.join(userDataDir, 'acira-agent', 'cloud-session', 'profile-1.json')
    require('node:fs').mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ v: 1, cipher: 'v1:!!!not-base64-json' }))
    const m = make({ userDataDir })
    await m.handlers['account.refresh']({ force: true })
    expect((await m.handlers['account.state']()).account.signedIn).toBe(false)
    expect(existsSync(file)).toBe(false)
  })

  it('sign out clears the file and the plan', async () => {
    const m = make()
    await signInByEmail(m)
    await waitFor(async () => (await m.handlers['account.state']()).account.signedIn)
    expect(await m.handlers['account.signOut']()).toEqual({ ok: true })
    expect(existsSync(path.join(m.userDataDir, 'acira-agent', 'cloud-session', 'profile-1.json'))).toBe(false)
    expect((await m.handlers['account.state']()).account).toMatchObject({ signedIn: false, plan: 'free' })
    expect(m.auth.providerEntries()).toEqual([])
    m.auth.dispose()
  })

  it('sign-in errors reach the panel as "CODE: plain words"', async () => {
    const m = make({ net: { handler: (url) => (url.includes('/auth/v1/otp') ? json({}, 429) : null) } })
    await expect(m.handlers['account.signIn']({ kind: 'email', email: 'a@b.co' })).rejects.toThrow('RATE_LIMITED: Too many sign-in emails. Wait a minute and try again.')
    await expect(m.handlers['account.signIn']({ kind: 'email', email: 'nope' })).rejects.toThrow(/^AUTH_FAILED: Enter a valid email address\.$/)
    await expect(m.handlers['account.signIn']({ kind: 'telepathy' })).rejects.toThrow(/^AUTH_FAILED: /)
    m.auth.dispose()
  })
})

describe('billing links', () => {
  async function signedIn(over) {
    const m = make(over)
    await m.handlers['account.signIn']({ kind: 'email', email: 'jordan@example.com' })
    const otp = m.fetchImpl.calls.find((c) => c.url.includes('/auth/v1/otp'))
    await get(`${new URL(otp.url).searchParams.get('redirect_to')}?code=c`)
    await waitFor(async () => (await m.handlers['account.state']()).account.signedIn)
    return m
  }

  it('Upgrade and Manage billing open the Stripe pages in the system browser', async () => {
    const m = await signedIn({ net: { plan: 'free' } })
    await m.handlers['account.upgrade']({ plan: 'pro' })
    expect(m.opened).toEqual(['https://checkout.stripe.com/c/pay/cs_1'])
    const portal = await signedIn({ net: { plan: 'pro' } })
    await portal.handlers['account.portal']()
    expect(portal.opened).toEqual(['https://billing.stripe.com/p/1'])
    await portal.handlers['account.portal']({ flow: 'update_card' }) // PAY11: "Update card" asks for the card form, every other key for nothing
    await portal.handlers['account.portal']({ flow: 'keep' })
    expect(portal.fetchImpl.calls.filter((c) => c.url.endsWith('/stripe-portal')).map((c) => c.body ?? null)).toEqual([null, '{"flow":"update_card"}', null])
    m.auth.dispose(); portal.auth.dispose()
  })

  it('refuses to open anything that is not https (or this computer)', async () => {
    const m = await signedIn({ net: { plan: 'free', checkoutUrl: 'https://checkout.stripe.com/x' } })
    m.opened.length = 0
    // the real client already refuses a non-https billing URL; the shell wrapper is the second lock
    const evil = await signedIn({ net: { plan: 'free', checkoutUrl: 'http://evil.example.com/pay' } })
    await expect(evil.handlers['account.upgrade']({})).rejects.toThrow(/^BILLING_ERROR:/)
    expect(evil.opened).toEqual([])
    m.auth.dispose(); evil.auth.dispose()
  })
})
