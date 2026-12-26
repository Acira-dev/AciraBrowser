// SPDX-License-Identifier: AGPL-3.0-only
// Magic links: the trusted service (desktop/agent/mail-link.cjs) with a scripted reader and a scripted redirect follower. The switch, the page checks before the mailbox, the matcher's
// refusals as fixed sentences, once-only, the tracking link, Stop, the reader giving full link addresses ONLY when asked for them, and: no address, no token, no mail text in a log,
// an audit line or a refusal.

import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import * as mailCode from '../../../src/vault/mail-code'
import * as mailLink from '../../../src/vault/mail-link'

const require = createRequire(import.meta.url)
const desktop = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', 'desktop', 'agent')
const { createMailLinkService } = require(join(desktop, 'mail-link.cjs')) as { createMailLinkService: (o: any) => { fetch: (r: any) => Promise<any> } }
const core = { mailCode, mailLink }

const TOKEN = 'k3j9x8w7v6u5t4s3r2q1p0o9n8m7l6k5j4h3g2f1'
const LINK = `https://app.acme.com/auth/magic?token=${TOKEN}`
const mail = (over: Record<string, unknown> = {}) => ({
  from: 'Acme <no-reply@acme.com>',
  subject: 'Your Acme sign-in link',
  text: 'Use the link below to sign in to Acme. It works once. If you did not ask for it, ignore this mail.',
  afterRequest: true,
  links: [LINK],
  ...over,
})

function setup(o: { on?: boolean; polls?: Array<any>; resolve?: (u: string) => Promise<string | undefined>; extraInfra?: string[] } = {}) {
  let clock = 1_000_000
  const polls = [...(o.polls ?? [[mail()]])]
  const state = { opened: 0, closed: 0, reads: 0, lastQuery: null as any }
  const reader = {
    id: 'fake',
    async open() {
      state.opened++
      return {
        async readNewest(q: any) {
          state.reads++
          state.lastQuery = q
          const next = polls.length > 1 ? polls.shift() : polls[0]
          return next && next.ok === false ? next : { ok: true, mails: next ? next.map((m: any) => ({ ...m })) : [] }
        },
        async close() {
          state.closed++
        },
      }
    },
  }
  const logs: unknown[][] = []
  const audits: any[] = []
  mailLink.configureMailLinks(() => o.on !== false)
  const service = createMailLinkService({
    core,
    settings: { get: () => o.on !== false },
    pickReader: () => reader,
    ...(o.resolve ? { resolve: o.resolve } : {}),
    ...(o.extraInfra ? { extraInfra: o.extraInfra } : {}),
    now: () => clock,
    waitMs: 20_000,
    pollMs: 5_000,
    delay: async (ms: number) => void (clock += ms),
    log: (...a: unknown[]) => void logs.push(a),
    audit: (e: any) => void audits.push(e),
  })
  const ask = (over: Record<string, unknown> = {}) => service.fetch({ runId: 'r1', tabId: 't1', profileId: 'p1', pageUrl: 'https://app.acme.com/check-your-email', askedAtMs: clock - 3_000, context: 'Check your e-mail', ...over })
  return { ask, state, logs, audits }
}

beforeEach(() => {
  mailCode.resetMailCodeState()
  mailLink.configureMailLinks(() => false)
})

describe('mail link service', () => {
  it('finds the one link, hands over the secrets to hide and the masked address, marks the mail used only when the caller confirms', async () => {
    const s = setup()
    const got = await s.ask()
    expect(got).toMatchObject({ ok: true, finalUrl: LINK, site: 'acme.com', senderHost: 'acme.com', masked: 'https://app.acme.com/auth/magic?[hidden]' })
    expect(got.secrets).toContain(TOKEN)
    expect(got.secrets).toContain(LINK)
    expect(got.masked).not.toContain(TOKEN)
    expect(s.state.lastQuery.senderDomains).toEqual(['acme.com'])
    expect(s.state.lastQuery.wantLinks).toBe(true)
    expect(s.state.closed).toBe(1)
    expect(s.audits).toEqual([])
    got.confirm()
    got.confirm()
    expect(s.audits).toEqual([{ site: 'acme.com', senderDomain: 'acme.com', runId: 'r1' }])
    expect(await s.ask()).toMatchObject({ ok: false, reason: 'already_used' })
  })

  it('switch off: nothing is read, the sentence says so', async () => {
    const s = setup({ on: false })
    const got = await s.ask()
    expect(got).toMatchObject({ ok: false, reason: 'switch_off' })
    expect(s.state.opened).toBe(0)
  })

  it('page problems end before the mailbox is touched (a bank, a payment page)', async () => {
    const s = setup()
    expect(await s.ask({ pageUrl: 'https://online.chase.com/signin' })).toMatchObject({ ok: false, reason: 'sensitive_site' })
    expect(await s.ask({ pageUrl: 'https://app.acme.com/payment/confirm', context: 'Confirm payment' })).toMatchObject({ ok: false })
    expect(s.state.opened).toBe(0)
  })

  it('refuses a link on another site, a look-alike, two links, a payment link: fixed sentences, never an address', async () => {
    const cases: Array<[string, any[], string]> = [
      ['link_site', [mail({ links: [`https://relay.example.net/auth?token=${TOKEN}`] })], 'link_site'],
      ['look-alike', [mail({ links: [`https://app.acme.com.evil.test/auth?token=${TOKEN}`] })], 'link_site'],
      ['user-info trick', [mail({ links: [`https://app.acme.com@evil.test/auth?token=${TOKEN}`] })], 'link_site'],
      ['two links', [mail({ links: [LINK, `https://app.acme.com/auth/magic?token=${'z'.repeat(40)}`] })], 'several_links'],
      ['payment link', [mail({ links: [`https://app.acme.com/confirm-payment?token=${TOKEN}`] })], 'link_kind'],
      ['wrong sender', [mail({ from: 'Evil <x@evil.test>' })], 'wrong_sender'],
    ]
    for (const [name, polls, reason] of cases) {
      const s = setup({ polls: [polls] })
      const got = await s.ask()
      expect(got, name).toMatchObject({ ok: false, reason })
      expect(JSON.stringify(got), name).not.toContain(TOKEN)
      expect(JSON.stringify(got), name).not.toMatch(/https?:/)
    }
  })

  it('follows a click-tracking link only through the resolver and only when it ENDS on the site', async () => {
    const tracked = `https://track.sendgrid.net/ls/click?upn=${'a1b2c3d4'.repeat(6)}`
    const seen: string[] = []
    const ends = setup({ polls: [[mail({ links: [tracked] })]], resolve: async (u) => (seen.push(u), LINK) })
    expect(await ends.ask()).toMatchObject({ ok: true, finalUrl: LINK })
    expect(seen).toEqual([tracked])
    const elsewhere = setup({ polls: [[mail({ links: [tracked] })]], resolve: async () => `https://relay.example.net/x?t=${TOKEN}` })
    expect(await elsewhere.ask()).toMatchObject({ ok: false, reason: 'link_site' })
    const unknown = setup({ polls: [[mail({ links: [tracked] })]], resolve: async () => undefined })
    expect(await unknown.ask()).toMatchObject({ ok: false, reason: 'link_unresolved' })
    const throws = setup({ polls: [[mail({ links: [tracked] })]], resolve: async () => Promise.reject(new Error('net')) })
    expect(await throws.ask()).toMatchObject({ ok: false, reason: 'link_unresolved' })
    const none = setup({ polls: [[mail({ links: [tracked] })]] })
    expect(await none.ask()).toMatchObject({ ok: false, reason: 'link_unresolved' })
  })

  it('a host that is not a known tracking host is never followed (the test profile may add its own, the product does not)', async () => {
    const tracked = 'https://trk.fixture.test/c/abc123'
    const seen: string[] = []
    const plain = setup({ polls: [[mail({ links: [tracked] })]], resolve: async (u) => (seen.push(u), LINK) })
    expect(await plain.ask()).toMatchObject({ ok: false, reason: 'link_site' })
    expect(seen).toEqual([])
    const withExtra = setup({ polls: [[mail({ links: [tracked] })]], resolve: async (u) => (seen.push(u), LINK), extraInfra: ['fixture.test'] })
    expect(await withExtra.ask()).toMatchObject({ ok: true })
    expect(seen).toEqual([tracked])
  })

  it('waits for a late mail, gives up with the fixed sentence, and stops when Stop is pressed', async () => {
    const late = setup({ polls: [[], [], [mail()]] })
    expect(await late.ask()).toMatchObject({ ok: true })
    expect(late.state.reads).toBe(3)
    const never = setup({ polls: [[]] })
    expect(await never.ask()).toMatchObject({ ok: false, reason: 'no_mail', message: expect.stringContaining('No new sign-in link arrived from acme.com') })
    const ctl = new AbortController()
    ctl.abort()
    const stopped = setup()
    expect(await stopped.ask({ signal: ctl.signal })).toMatchObject({ ok: false, reason: 'cancelled' })
  })

  it('reader failures are fixed sentences', async () => {
    const s = setup({ polls: [[]] })
    const bad = await s.ask({ pageUrl: 'ftp://acme.com/x' })
    expect(bad.ok).toBe(false)
    const signedOut = setup({ polls: [{ ok: false, reason: 'not_signed_in' }] as any })
    expect(await signedOut.ask()).toMatchObject({ ok: false, reason: 'not_signed_in' })
  })

  it('no token, address or mail sentence in any log or audit line', async () => {
    const s = setup()
    const got = await s.ask()
    got.confirm()
    const blob = JSON.stringify([s.logs, s.audits])
    expect(blob).not.toContain(TOKEN)
    expect(blob).not.toContain('magic')
    expect(blob).not.toContain('works once')
  })
})
