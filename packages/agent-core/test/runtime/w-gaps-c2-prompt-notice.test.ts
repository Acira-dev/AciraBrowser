// SPDX-License-Identifier: AGPL-3.0-only
// W-GAPS-C2 (item 3): a browser prompt refused in a tab a run holds (client certificate, passkey, print dialog, payment sheet) becomes ONE notice event per (kind, site) for the task; the first of the task is the
// quiet line in the chat (`first`), every one is an Activity / Audit row with the catalog sentence and the site. Deterministic: nothing from the page or the model, no question.
import { afterEach, describe, expect, it } from 'vitest'
import { promptNotice, PROMPT_NOTICE_TPL } from '../../src/runtime/prompt-notice'
import { SAY_EN, sayId } from '../../src/say'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

describe('promptNotice', () => {
  it('one notice per kind and site for a task; the first is the chat line; a site with no host and an unknown kind give none', () => {
    const run = {}
    const a = promptNotice(run, { tabId: 't1', kind: 'passkey', url: 'https://www.Shop.example/login?x=1' })
    expect(a).toEqual({ type: 'notice', level: 'info', tpl: 'notice.prompt_passkey', values: { site: 'shop.example', kind: 'passkey', first: true } })
    expect(promptNotice(run, { tabId: 't1', kind: 'passkey', url: 'https://shop.example/other' })).toBeNull() // same kind, same site: told already
    expect(promptNotice(run, { tabId: 't1', kind: 'print', url: 'https://shop.example/' })).toMatchObject({ tpl: 'notice.prompt_print', values: { first: false } })
    expect(promptNotice(run, { tabId: 't1', kind: 'payment', url: 'https://pay.example/' })).toMatchObject({ tpl: 'notice.prompt_payment', values: { site: 'pay.example', first: false } })
    expect(promptNotice(run, { tabId: 't1', kind: 'client_certificate', url: 'https://mtls.example/' })).toMatchObject({ tpl: 'notice.prompt_certificate' })
    expect(promptNotice(run, { tabId: 't1', kind: 'http_auth', url: 'https://intranet.example/' })).toMatchObject({ tpl: 'notice.prompt_http_auth', values: { site: 'intranet.example' } })
    expect(promptNotice({}, { tabId: 't1', kind: 'passkey', url: '' })).toBeNull()
    expect(promptNotice({}, { tabId: 't1', kind: 'passkey', url: 'about:blank' })).toBeNull()
    expect(promptNotice({}, { tabId: 't1', kind: 'nonsense' as never, url: 'https://x.example/' })).toBeNull()
  })

  it('a page that keeps asking adds at most a few rows to one task; another task starts again', () => {
    const run = {}
    let told = 0
    for (let i = 0; i < 30; i++) if (promptNotice(run, { tabId: 't1', kind: 'print', url: `https://s${i}.example/` })) told++
    expect(told).toBe(8)
    expect(promptNotice({}, { tabId: 't1', kind: 'print', url: 'https://s1.example/' })).toMatchObject({ values: { first: true } })
  })

  it('every notice has its catalog sentence with the site as the one parameter', () => {
    for (const tpl of Object.values(PROMPT_NOTICE_TPL)) {
      const id = sayId('say.notice.', tpl.replace(/^notice\./, ''))
      expect(id, tpl).toBeTruthy()
      expect(SAY_EN[id!]).toContain('{site}')
      // OFFICE-A cause 5: the passive passkey check asked the person for nothing, so it says so (its own sentence is pinned in office-a-prompts.test.ts)
      if (tpl === 'notice.prompt_passkey_passive') continue
      expect(SAY_EN[id!]).toContain('The agent did not answer it; you can do that step yourself.')
    }
  })
})

const idleAgent = () => fakeAgentFactory((opts) => new Promise<void>((resolve) => { if (opts.signal?.aborted) return resolve(); opts.signal?.addEventListener('abort', () => resolve(), { once: true }) }))
let harnesses: Harness[] = []
afterEach(async () => { for (const h of harnesses) await h.rt.dispose(); harnesses = [] })

describe('R101 SEC-L2a item 4: a prompt only the person can answer pauses the run in "needs you"', () => {
  const setup = async () => {
    const h = makeHarness({ agent: idleAgent() })
    harnesses.push(h)
    const { run } = await startIdleAgentRun(h, { text: 'Please look at https://shop.test for me' })
    const tab = h.host.addTab('https://shop.test/cart', { active: false })
    h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
    await h.rt.tabs.whenReady(run.id, 'root')
    return { h, run, tab }
  }
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20))
  it('an HTTP sign-in box, a passkey, a client certificate and a payment sheet hand the tab over once per kind and site; the print dialog only tells; the hand-over action releases it', async () => {
    const { h, run, tab } = await setup()
    const requested = () => h.eventsOf('takeover', run.id).filter((e) => (e as { state?: string }).state === 'requested') as Array<{ reason: string; tabId: string }>
    h.host.firePromptDismissed({ tabId: tab.tabId, kind: 'print', url: 'https://shop.test/receipt' })
    await settle()
    expect(run.takeovers.has(tab.tabId)).toBe(false)
    expect(requested()).toEqual([])
    h.host.firePromptDismissed({ tabId: tab.tabId, kind: 'http_auth', url: 'https://shop.test/admin' })
    await settle()
    expect(run.takeovers.get(tab.tabId)).toMatchObject({ kind: 'help', reason: 'other' })
    expect(requested().map((e) => [e.reason, e.tabId])).toEqual([['other', tab.tabId]])
    expect(h.eventsOf('notice', run.id).map((e) => (e as { tpl?: string }).tpl)).toContain('notice.prompt_http_auth')
    // a second prompt of the same kind on the same site: told already, no second pause
    h.host.firePromptDismissed({ tabId: tab.tabId, kind: 'http_auth', url: 'https://shop.test/admin' })
    await settle()
    expect(requested().length).toBe(1)
    expect(h.rt.handback(run.id, tab.tabId)).toBe(true)
    await settle()
    expect(run.takeovers.has(tab.tabId)).toBe(false)
    for (const kind of ['passkey', 'client_certificate', 'payment'] as const) {
      h.host.firePromptDismissed({ tabId: tab.tabId, kind, url: 'https://shop.test/step' })
      await settle()
      expect(run.takeovers.has(tab.tabId), kind).toBe(true)
      h.rt.handback(run.id, tab.tabId)
      await settle()
    }
  })
  it('a tab the person already holds stays as it is; a tab nobody holds is nobody\'s; Stop releases the wait', async () => {
    const { h, run, tab } = await setup()
    const other = h.host.addTab('https://elsewhere.test/', { active: false })
    h.host.firePromptDismissed({ tabId: other.tabId, kind: 'passkey', url: 'https://elsewhere.test/' })
    await settle()
    expect(run.takeovers.size).toBe(0)
    h.host.firePromptDismissed({ tabId: tab.tabId, kind: 'client_certificate', url: 'https://shop.test/mtls' })
    await settle()
    expect(run.takeovers.size).toBe(1)
    h.host.firePromptDismissed({ tabId: tab.tabId, kind: 'payment', url: 'https://shop.test/pay' }) // already in the person's hands: no second lock
    await settle()
    expect(run.takeovers.size).toBe(1)
    await h.rt.stop(run.id)
    await settle()
    expect(run.takeovers.size).toBe(0)
  })
})

describe('the run tells the person once per task', () => {
  it('a refused prompt in a tab the run holds is a notice event (Activity, Audit, one chat line); a tab nobody holds is nobody\'s', async () => {
    const h = makeHarness({ agent: idleAgent() })
    harnesses.push(h)
    const { run } = await startIdleAgentRun(h, { text: 'Please look at https://shop.test for me' })
    const tab = h.host.addTab('https://shop.test/cart', { active: false })
    h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
    await h.rt.tabs.whenReady(run.id, 'root')
    const other = h.host.addTab('https://elsewhere.test/', { active: false }) // the person's own tab: not claimed
    const notices = () => h.eventsOf('notice', run.id).filter((e) => String((e as { tpl?: string }).tpl).startsWith('notice.prompt_')) as Array<{ tpl: string; level: string; values: Record<string, unknown> }>
    h.host.firePromptDismissed({ tabId: tab.tabId, kind: 'passkey', url: 'https://shop.test/login' })
    h.host.firePromptDismissed({ tabId: tab.tabId, kind: 'passkey', url: 'https://shop.test/login' }) // again: told already
    h.host.firePromptDismissed({ tabId: tab.tabId, kind: 'print', url: 'https://shop.test/receipt' })
    h.host.firePromptDismissed({ tabId: other.tabId, kind: 'passkey', url: 'https://elsewhere.test/' })
    expect(notices().map((n) => [n.tpl, n.level, n.values.site, n.values.first])).toEqual([
      ['notice.prompt_passkey', 'info', 'shop.test', true],
      ['notice.prompt_print', 'info', 'shop.test', false],
    ])
  })
})
