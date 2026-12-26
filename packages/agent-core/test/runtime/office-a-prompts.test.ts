// SPDX-License-Identifier: AGPL-3.0-only
// OFFICE-A cause 4 (sign-in pop-ups toward an identity provider are followed, the consent stays asked) and cause 5 (a passive passkey check never pauses the run; a real passkey prompt pauses it
// without a false "the user took control", and Hand back resumes the waiting call).
import { afterEach, describe, expect, it } from 'vitest'
import type { ToolResult } from '../../src/contracts'
import { followsAsSignInPopup, isIdentityProviderSignIn } from '../../src/runtime/idp'
import { promptNotice, PAUSING_PROMPTS, PROMPT_NOTICE_TPL } from '../../src/runtime/prompt-notice'
import { PROMPT_PAUSE_TIMEOUT, waitPromptPause } from '../../src/runtime/takeover'
import type { TakeoverLock } from '../../src/runtime/run'
import { SAY_EN, sayId } from '../../src/say'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

describe('cause 4: the identity providers\' sign-in origins', () => {
  it('only the four known sign-in origins, over https, with no look-alikes', () => {
    expect(isIdentityProviderSignIn('https://accounts.google.com/o/oauth2/v2/auth?client_id=1&redirect_uri=x')).toBe(true)
    expect(isIdentityProviderSignIn('https://login.microsoftonline.com/common/oauth2/v2.0/authorize')).toBe(true)
    expect(isIdentityProviderSignIn('https://appleid.apple.com/auth/authorize?client_id=1')).toBe(true)
    expect(isIdentityProviderSignIn('https://github.com/login/oauth/authorize?client_id=1')).toBe(true)
    // everything else keeps today's rule
    expect(isIdentityProviderSignIn('https://github.com/login')).toBe(false)
    expect(isIdentityProviderSignIn('https://github.com/Acira-dev/repo')).toBe(false)
    expect(isIdentityProviderSignIn('https://github.com/login/oauthx')).toBe(false)
    expect(isIdentityProviderSignIn('https://accounts.google.com.evil.example/o/oauth2')).toBe(false)
    expect(isIdentityProviderSignIn('https://evil.example/accounts.google.com')).toBe(false)
    expect(isIdentityProviderSignIn('http://accounts.google.com/signin')).toBe(false)
    expect(isIdentityProviderSignIn('https://user:pw@accounts.google.com/signin')).toBe(false)
    expect(isIdentityProviderSignIn('https://www.google.com/')).toBe(false)
    expect(isIdentityProviderSignIn('not a url')).toBe(false)
  })
})

describe('cause 5: passive passkey checks', () => {
  it('a passive check is an Activity row only: never the chat line, never in the pausing kinds', () => {
    expect(PAUSING_PROMPTS.has('passkey_passive')).toBe(false)
    expect(PAUSING_PROMPTS.has('passkey')).toBe(true)
    const run = {}
    expect(promptNotice(run, { tabId: 't1', kind: 'passkey_passive', url: 'https://www.amazon.com/' })).toEqual({ type: 'notice', level: 'info', tpl: 'notice.prompt_passkey_passive', values: { site: 'amazon.com', kind: 'passkey_passive', first: false } })
    expect(promptNotice(run, { tabId: 't1', kind: 'passkey_passive', url: 'https://www.amazon.com/ap/signin' })).toBeNull() // told already for this site
    // the first REAL prompt of the task still takes the chat line
    expect(promptNotice(run, { tabId: 't1', kind: 'passkey', url: 'https://www.amazon.com/ap/signin' })).toMatchObject({ tpl: 'notice.prompt_passkey', values: { first: true } })
  })

  it('has its own plain sentence (it did not ask the person for anything)', () => {
    const id = sayId('say.notice.', PROMPT_NOTICE_TPL.passkey_passive.replace(/^notice\./, ''))
    expect(id).toBeTruthy()
    expect(SAY_EN[id!]).toBe('{site} checked for passkeys by itself. The agent ignored it and kept going.')
    expect(SAY_EN[id!]).not.toMatch(/took control|you can do that step/)
  })
})

describe('waitPromptPause', () => {
  const lock = (over: Partial<TakeoverLock> = {}): TakeoverLock => {
    let resolve!: (v: 'handed_back' | 'cancelled') => void
    const promise = new Promise<'handed_back' | 'cancelled'>((r) => (resolve = r))
    return { tabId: 't1', reason: 'other', kind: 'help', since: 0, abort: new AbortController(), handback: { promise, resolve } as never, origin: 'prompt', ...over } as TakeoverLock
  }
  it('another lock (the person took over) is not waited for: the caller refuses as before', async () => {
    expect(await waitPromptPause(undefined, new AbortController().signal)).toBe('none')
    expect(await waitPromptPause(lock({ origin: undefined, kind: 'user_input' }), new AbortController().signal)).toBe('none')
  })
  it('a prompt pause waits for the hand-back, then resumes', async () => {
    const l = lock()
    let out = ''
    const p = waitPromptPause(l, new AbortController().signal).then((v) => (out = v))
    await Promise.resolve()
    expect(out).toBe('')
    ;(l.handback as unknown as { resolve: (v: string) => void }).resolve('handed_back')
    await p
    expect(out).toBe('resumed')
  })
  it('Stop ends the wait; so does the time limit (told plainly, never "the user took control")', async () => {
    const stop = new AbortController()
    const p = waitPromptPause(lock(), stop.signal)
    stop.abort()
    expect(await p).toBe('cancelled')
    const l = lock()
    l.timedOut = true
    ;(l.handback as unknown as { resolve: (v: string) => void }).resolve('handed_back')
    expect(await waitPromptPause(l, new AbortController().signal)).toBe('timed_out')
    expect(PROMPT_PAUSE_TIMEOUT).not.toMatch(/took control/)
  })
})

const idleAgent = () => fakeAgentFactory((opts) => new Promise<void>((resolve) => { if (opts.signal?.aborted) return resolve(); opts.signal?.addEventListener('abort', () => resolve(), { once: true }) }))
let hs: Harness[] = []
afterEach(async () => { for (const h of hs) await h.rt.dispose(); hs = [] })
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20))

async function setup() {
  const h = makeHarness({ agent: idleAgent() })
  hs.push(h)
  const { run } = await startIdleAgentRun(h, { text: 'Please sign me in at https://shop.test' })
  const tab = h.host.addTab('https://shop.test/login', { active: false })
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  const call = (tool: string, args: unknown): Promise<ToolResult> => h.rt.dispatcher.dispatch(run, { tool, args, workerId: 'root', signal: new AbortController().signal })
  return { h, run, tab, call }
}

describe('cause 5 in a run', () => {
  it('a passive passkey check is one quiet Activity row: no hand-over, the run keeps working', async () => {
    const { h, run, tab, call } = await setup()
    h.host.firePromptDismissed({ tabId: tab.tabId, kind: 'passkey_passive', url: 'https://shop.test/login' })
    await settle()
    expect(run.takeovers.size).toBe(0)
    expect(h.eventsOf('takeover', run.id)).toEqual([])
    const rows = h.eventsOf('notice', run.id).filter((e) => String((e as { tpl?: string }).tpl).startsWith('notice.prompt_'))
    expect(rows.map((e) => (e as { tpl: string }).tpl)).toEqual(['notice.prompt_passkey_passive'])
    expect((await call('snapshot', { tab: tab.tabId })).ok).toBe(true)
  })

  it('a real passkey prompt pauses the run; the next call WAITS and Hand back resumes it (no "user took control", no ended turn)', async () => {
    const { h, run, tab, call } = await setup()
    h.host.firePromptDismissed({ tabId: tab.tabId, kind: 'passkey', url: 'https://shop.test/login' })
    await settle()
    const lock = run.takeovers.get(tab.tabId)
    expect(lock).toMatchObject({ kind: 'help', reason: 'other', origin: 'prompt' })
    expect(run.tabSignal(tab.tabId).aborted).toBe(false) // nothing in flight was cut off with a false "the user took control"
    let settled: ToolResult | undefined
    const waiting = call('snapshot', { tab: tab.tabId }).then((r) => (settled = r))
    await settle()
    expect(settled).toBeUndefined() // waiting, not refused
    expect(h.rt.handback(run.id, tab.tabId)).toBe(true)
    await waiting
    expect(settled?.ok).toBe(true)
  })

  it('Stop while the call waits ends it as cancelled, not as a refusal', async () => {
    const { h, run, tab } = await setup()
    h.host.firePromptDismissed({ tabId: tab.tabId, kind: 'passkey', url: 'https://shop.test/login' })
    await settle()
    const stop = new AbortController()
    const waiting = h.rt.dispatcher.dispatch(run, { tool: 'snapshot', args: { tab: tab.tabId }, workerId: 'root', signal: stop.signal })
    await settle()
    stop.abort()
    expect(await waiting).toMatchObject({ ok: false, code: 'cancelled' })
  })

  // RULED 12 Dec 2026 (the team): HB1: a person who really took over (typed in the tab) used to get a "user_has_control" refusal here; the model read it as the end of the task and Hand back continued nothing.
  // The call now WAITS for the hand-back like a prompt pause and goes on (test/runtime/handback-resume.test.ts proves the rest).
  it('a person who really took over (typed in the tab): the call waits for the hand back instead of being refused', async () => {
    const { h, run, tab, call } = await setup()
    h.host.fireUserInput(tab.tabId)
    let settled: ToolResult | undefined
    const waiting = call('snapshot', { tab: tab.tabId }).then((r) => (settled = r))
    await settle()
    expect(settled).toBeUndefined()
    expect(run.takeovers.get(tab.tabId)?.origin).toBeUndefined()
    h.rt.handback(run.id, tab.tabId)
    await waiting
    expect(settled?.ok).toBe(true)
  })
})

describe('cause 4 in a run: a pop-up of the agent\'s own click toward a sign-in provider is followed', () => {
  const popup = (h: Harness, tabId: string, url: string) => h.host.fireNavigation({ tabId, url, kind: 'popup', acting: true, pageInitiated: true } as never)

  it('accounts.google.com opened by the agent\'s click is allowed at once, with no question about the window', async () => {
    const { h, run, tab } = await setup()
    expect(await popup(h, tab.tabId, 'https://accounts.google.com/o/oauth2/v2/auth?client_id=1&redirect_uri=https%3A%2F%2Fshop.test%2Fcb&response_type=code')).toBe(true)
    expect(await popup(h, tab.tabId, 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=1')).toBe(true)
    expect(h.eventsOf('approval.requested' as never, run.id)).toHaveLength(0)
  })

  it('only the agent\'s own click opens it: a page script, another kind of event or another host keeps today\'s rule', () => {
    const g = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=1'
    expect(followsAsSignInPopup({ kind: 'popup', acting: true, url: g })).toBe(true)
    expect(followsAsSignInPopup({ kind: 'popup', acting: false, url: g })).toBe(false) // the page opened it by itself
    expect(followsAsSignInPopup({ kind: 'popup', url: g })).toBe(false)
    expect(followsAsSignInPopup({ kind: 'navigate', acting: true, url: g })).toBe(false) // only pop-ups
    expect(followsAsSignInPopup({ kind: 'popup', acting: true, url: 'https://evil.test/phish?client_id=1' })).toBe(false)
    expect(followsAsSignInPopup({ kind: 'popup', acting: true, url: 'https://accounts.google.com.evil.test/signin' })).toBe(false)
  })
})
