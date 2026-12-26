// SPDX-License-Identifier: AGPL-3.0-only
// Mail codes: the trusted service (desktop/agent/mail-code.cjs) with a scripted reader. Switch, page checks before the mailbox, polling, the matcher's refusals as fixed sentences,
// once-only, Stop, and: nothing of a mail or a code in a log or an audit line.

import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as mailCode from '../../../src/vault/mail-code'

const require = createRequire(import.meta.url)
const desktop = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', 'desktop', 'agent')
const { createMailCodeService } = require(join(desktop, 'mail-code.cjs')) as { createMailCodeService: (o: any) => { fetch: (r: any) => Promise<any> } }
const core = { mailCode }

const CODE = '482913'
const mail = (over: Record<string, unknown> = {}) => ({ from: 'Acme <no-reply@acme.com>', subject: 'Your Acme verification code', text: `Your verification code is ${CODE}. It expires in 10 minutes.`, afterRequest: true, linkHosts: [], ...over })

function setup(o: { on?: boolean; polls?: Array<any>; openError?: any } = {}) {
  let clock = 1_000_000
  const polls = [...(o.polls ?? [[mail()]])]
  const state = { opened: 0, closed: 0, reads: 0, lastQuery: null as any }
  const reader = {
    id: 'fake',
    async open() {
      state.opened++
      if (o.openError) throw o.openError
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
  const service = createMailCodeService({
    core,
    settings: { get: (_k: string, f: unknown) => (o.on === false ? false : f === false ? true : f) },
    pickReader: () => reader,
    now: () => clock,
    waitMs: 20_000,
    pollMs: 5_000,
    delay: async (ms: number) => void (clock += ms),
    log: (...a: unknown[]) => void logs.push(a),
    audit: (e: any) => void audits.push(e),
  })
  const ask = (over: Record<string, unknown> = {}) => service.fetch({ runId: 'r1', tabId: 't1', profileId: 'p1', pageUrl: 'https://app.acme.com/verify', askedAtMs: clock - 3_000, context: 'Verify your email', signal: new AbortController().signal, ...over })
  return { ask, state, logs, audits, tick: (ms: number) => void (clock += ms) }
}

beforeEach(() => mailCode.resetMailCodeState())

describe('mail code service', () => {
  it('finds the one code, then marks the mail used and audits it only when the caller confirms', async () => {
    const s = setup()
    const got = await s.ask()
    expect(got).toMatchObject({ ok: true, code: CODE, senderDomain: 'acme.com', site: 'acme.com' })
    expect(s.state.closed).toBe(1)
    expect(s.state.lastQuery.senderDomains).toEqual(['acme.com'])
    expect(s.audits).toEqual([])
    got.confirm()
    got.confirm()
    expect(s.audits).toEqual([{ site: 'acme.com', senderDomain: 'acme.com', runId: 'r1' }])
    // the same mail is never used a second time
    const again = await s.ask()
    expect(again).toMatchObject({ ok: false, reason: 'already_used' })
  })

  it('does nothing and reads nothing when the switch is off', async () => {
    const s = setup({ on: false })
    const got = await s.ask()
    expect(got).toMatchObject({ ok: false, reason: 'switch_off' })
    expect(s.state.opened).toBe(0)
  })

  it('judges the page before it touches the mailbox: a bank, a payment page, a request that expired', async () => {
    const s = setup()
    expect(await s.ask({ pageUrl: 'https://www.chase.com/login' })).toMatchObject({ ok: false, reason: 'sensitive_site' })
    expect(await s.ask({ context: 'Confirm payment' })).toMatchObject({ ok: false, reason: 'page_kind' })
    s.tick(20 * 60_000)
    expect(await s.ask({ askedAtMs: 1_000_000 })).toMatchObject({ ok: false, reason: 'stale' })
    expect(s.state.opened).toBe(0)
  })

  it('waits for the mail: empty polls, then the code', async () => {
    const s = setup({ polls: [[], [], [mail()]] })
    const got = await s.ask()
    expect(got).toMatchObject({ ok: true, code: CODE })
    expect(s.state.reads).toBe(3)
  })

  it('gives up with the plain sentence when no mail arrives', async () => {
    const s = setup({ polls: [[]] })
    const got = await s.ask()
    expect(got).toMatchObject({ ok: false, reason: 'no_mail', message: 'No new code arrived from acme.com. You can enter it yourself.', toolCode: 'blocked_by_policy' })
    expect(s.state.closed).toBe(1)
  })

  it('stops at once, without waiting, for a mail it must not use (relay, doubled, payment)', async () => {
    const wrong = await setup({ polls: [[mail({ from: 'no-reply@other-site.com' })]] }).ask()
    expect(wrong).toMatchObject({ ok: false, reason: 'wrong_sender' })
    const two = await setup({ polls: [[mail(), mail({ text: 'Your verification code is 771204.' })]] }).ask()
    expect(two).toMatchObject({ ok: false, reason: 'several_mails' })
    const pay = await setup({ polls: [[mail({ text: `Your verification code is ${CODE} to confirm your payment of 20.00.` })]] }).ask()
    expect(pay).toMatchObject({ ok: false, reason: 'mail_kind' })
    for (const r of [wrong, two, pay]) expect(r.message).not.toMatch(/\d{4,}/)
  })

  it('reports a mailbox it cannot read in plain words', async () => {
    const out = await setup({ openError: Object.assign(new Error('x'), { reason: 'not_signed_in' }) }).ask()
    expect(out).toMatchObject({ ok: false, reason: 'not_signed_in' })
    expect(out.message).toMatch(/enter it yourself/)
    const down = await setup({ polls: [{ ok: false, reason: 'unavailable' }] }).ask()
    expect(down).toMatchObject({ ok: false, reason: 'unavailable' })
  })

  it('stops when the run is stopped', async () => {
    const ac = new AbortController()
    const s = setup({ polls: [[]] })
    ac.abort()
    const got = await s.ask({ signal: ac.signal })
    expect(got).toMatchObject({ ok: false, reason: 'cancelled', toolCode: 'cancelled' })
    expect(s.state.closed).toBe(1)
  })

  it('asks the reader only for the page\'s own sender domains (and its reviewed aliases)', async () => {
    const s = setup({ polls: [[]] })
    await s.ask({ pageUrl: 'https://www.youtube.com/signin' }).catch(() => {})
    expect(s.state.lastQuery.senderDomains).toContain('youtube.com')
    expect(s.state.lastQuery.senderDomains).toContain('google.com')
    expect(s.state.lastQuery.senderDomains).not.toContain('acme.com')
  })

  it('leaks nothing: no log line, no audit entry, no refusal carries the code or a mail sentence', async () => {
    const s = setup({ polls: [[mail({ text: `Your verification code is ${CODE}. SECRET-MAIL-SENTENCE-9` })]] })
    const got = await s.ask()
    got.confirm()
    const refusal = await setup({ polls: [[mail({ from: 'no-reply@other-site.com', text: `Your verification code is ${CODE}. SECRET-MAIL-SENTENCE-9` })]] }).ask()
    const everything = JSON.stringify({ logs: s.logs, audits: s.audits, refusal })
    expect(everything).not.toContain(CODE)
    expect(everything).not.toContain('SECRET-MAIL-SENTENCE-9')
  })
})

describe('the feature is off until the person switches it on', () => {
  it('the global switch reads OFF by default and ON only when the setting says so', () => {
    expect(mailCode.mailCodesEnabled()).toBe(false)
    mailCode.configureMailCodes(() => true)
    expect(mailCode.mailCodesEnabled()).toBe(true)
    mailCode.configureMailCodes(() => {
      throw new Error('settings unreadable')
    })
    expect(mailCode.mailCodesEnabled()).toBe(false)
  })
  it('the plan-card row exists only with the switch on, a sign-in task and an ordinary site', () => {
    const row = (o: Partial<Parameters<typeof mailCode.mailCodePlanRow>[0]>) => mailCode.mailCodePlanRow({ userMessages: ['Sign up on acme.com'], sites: ['https://acme.com'], enabled: true, ...o })
    expect(row({})).toMatchObject({ actionClass: 'mail_code_fill', site: 'https://acme.com', decision: 'ask' })
    expect(row({ enabled: false })).toBeUndefined()
    expect(row({ userMessages: ['read the news on acme.com'] })).toBeUndefined()
    expect(row({ sites: ['https://www.chase.com'] })).toBeUndefined()
    expect(mailCode.mailCodeSiteRule('https://acme.com')).toEqual({ scope: 'website', origin: 'https://acme.com', actionClass: 'mail_code_fill', decision: 'allow' })
    expect(mailCode.mailCodeSiteRule('https://www.chase.com')).toBeUndefined()
  })
})

vi.useRealTimers()
