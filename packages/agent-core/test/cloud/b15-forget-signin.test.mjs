// SPDX-License-Identifier: AGPL-3.0-only
// Security review SJ-1 (25 Dec, on the co-founder's PAY15 join): a browser profile removed in the seconds between the provider's answer and its account. dispose() only LEAVES a sign-in (PAY15: one the provider has answered is
// finished), so the removed profile's unit used to keep that session in memory and never end it on the server. forget() now cancels it: the session is ended on the server with its own token and nothing is kept.
// Plain Node: the real core and the real shell unit, a network that answers when the test says so. No provider is contacted.
import { request } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as core from '../../src/cloud'

const require = createRequire(import.meta.url)
const { createProfileAccount, sessionFileOf } = require('../../../../desktop/agent/cloud-auth.cjs')
import { existsSync } from 'node:fs'
const ENV = { ACIRA_CLOUD_URL: 'http://127.0.0.1:54421', ACIRA_CLOUD_ANON_KEY: 'anon-fixture', ACIRA_AUTH_PROVIDERS: 'google,microsoft,github' }
const dirs = []
afterEach(() => { while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true }) })
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const box = { available: () => true, encrypt: (s) => 'v1:' + Buffer.from(s).reverse().toString('base64'), decrypt: (c) => Buffer.from(c.slice(3), 'base64').reverse().toString() }
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms = 3000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await settle(10) } throw new Error('timed out') }
const tokens = (who) => ({ access_token: `access-${who}-1`, refresh_token: `refresh-${who}-1`, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: who, email: `${who}@example.com` } })
const entitled = (who) => json({ account: { signedIn: true, userId: who, plan: 'free', status: 'none', creditsTotalMicro: 0, creditsUsedMicro: 0 }, entitlements: { includedAi: false, maxParallelWorkers: 1, schedules: true, phone: false } })

describe('red team SJ-1: a removed profile ends a sign-in the provider has already answered', () => {
  for (const [end, moment] of [['removed', 'the exchange'], ['removed', 'the account'], ['quit', 'the exchange'], ['quit', 'the account']]) {
    it(`${end} while ${moment} is on its way: ${end === 'removed' ? 'ended on the server with its own token, nothing kept' : 'nothing half stored: no session, or a whole one the next start reads back'}`, async () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'acira-sj1-'))
      dirs.push(dir)
      let release
      const held = new Promise((r) => { release = r })
      const calls = [], logouts = [], opened = []
      const fetchImpl = async (input, init) => {
        const url = typeof input === 'string' ? input : input.href
        calls.push(url)
        if (url.includes('grant_type=pkce')) { if (moment === 'the exchange') await held; return json(tokens('bea')) }
        if (url.includes('/auth/v1/logout')) { logouts.push(new Headers(init?.headers).get('authorization')); return new Response(null, { status: 204 }) }
        if (url.endsWith('/auth/v1/user')) return json({ id: 'bea', factors: [] })
        if (/\/functions\/v1\/entitlements(\?|$)/.test(url)) { if (moment === 'the account') await held; return entitled('bea') }
        return json({}, 404)
      }
      const tabs = { current: async () => 'panel-tab', open: async (a) => { opened.push(a.url); return { tabId: `tab-${opened.length}` } }, select: async () => undefined, close: async () => undefined, onClosed: () => () => undefined }
      const unit = createProfileAccount({ core, userDataDir: dir, secretBox: box, shell: { openExternal: () => undefined }, env: ENV, fetchImpl, log: { warn: () => undefined }, signInTab: tabs, tabWatchMs: 20 }, 'profile-1')
      unit.start()
      await unit.ipcHandlers()['account.signIn']({ kind: 'oauth', provider: 'google' })
      await waitFor(() => opened.length > 0)
      const back = new URL(`${new URL(opened.at(-1)).searchParams.get('redirect_to')}?code=fixture-code`)
      request({ host: back.hostname, port: back.port, path: back.pathname + back.search, agent: false }, (res) => { res.resume() }).on('error', () => undefined).end()
      await waitFor(() => calls.some((u) => (moment === 'the exchange' ? u.includes('grant_type=pkce') : /\/entitlements/.test(u))))
      if (end === 'removed') {
        unit.forget()
        release()
        await waitFor(() => logouts.length > 0)
        await settle(150)
        expect(logouts).toContain('Bearer access-bea-1')
        expect((await unit.cloud.session.current())?.userId ?? null).toBe(null)
        return
      }
      // an ordinary quit (the app lets every unit go): the person took nothing back, so finishing or ending are both fine, but never half: the next start finds no session or a whole one
      unit.dispose()
      release()
      await settle(400)
      const file = sessionFileOf(path.join(dir, 'acira-agent'), 'profile-1')
      const next = createProfileAccount({ core, userDataDir: dir, secretBox: box, shell: { openExternal: () => undefined }, env: ENV, fetchImpl: async (input) => { const url = typeof input === 'string' ? input : input.href; if (url.endsWith('/auth/v1/user')) return json({ id: 'bea', factors: [] }); if (/entitlements/.test(url)) return entitled('bea'); return json({}, 404) }, log: { warn: () => undefined }, signInTab: tabs, tabWatchMs: 20 }, 'profile-1')
      const reread = await next.cloud.session.current().catch(() => 'unreadable')
      next.dispose()
      console.log(`SJ-1 quit while ${moment} was on its way: ${existsSync(file) ? 'the sign-in finished, its whole session is stored' : 'no session is stored'}`)
      expect(reread === null || reread?.userId === 'bea').toBe(true)   // no session, or the whole session of that sign-in (never a file it cannot read)
      expect(existsSync(file) ? reread?.userId : null).toBe(existsSync(file) ? 'bea' : null)
    })
  }
})
