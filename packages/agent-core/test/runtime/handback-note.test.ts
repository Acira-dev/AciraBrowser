// SPDX-License-Identifier: AGPL-3.0-only
// TO-1: the note the person writes when they hand control back reaches the agent (as quoted user words in the tool result) and counts as their own message.
import { afterEach, describe, expect, it } from 'vitest'
import type { ToolResult } from '../../src/contracts'
import { Takeover } from '../../src/runtime/takeover'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

async function setup() {
  const h = makeHarness({
    agent: fakeAgentFactory(
      (opts) =>
        new Promise<void>((resolve) => {
          if (opts.signal?.aborted) return resolve()
          opts.signal?.addEventListener('abort', () => resolve(), { once: true })
        }),
    ),
  })
  hs.push(h)
  ;(h.rt.dispatcher as unknown as { offerCheck: unknown }).offerCheck = async () => undefined // SHOP4 (REAL39): a model-asked robot-check help on a fresh site is first an OFFER (shop4-checks.test.ts); this file tests the hand-over mechanics themselves, so the offer step is switched off here
  const { run } = await startIdleAgentRun(h)
  const tab = h.host.addTab('https://shop.test/cart')
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  const call = (tool: string, args: unknown): Promise<ToolResult> => h.rt.dispatcher.dispatch(run, { tool, args, workerId: 'root', signal: new AbortController().signal })
  return { h, run, tab, call }
}

describe('Takeover.cleanNote', () => {
  it('keeps one line of the person\'s words, at most 300 characters, without control or bidi characters', () => {
    expect(Takeover.cleanNote('  I picked the blue one,\n continue to checkout  ')).toBe('I picked the blue one, continue to checkout')
    expect(Takeover.cleanNote('a‮b​c\u0000d')).toBe('a b c d')
    expect(Takeover.cleanNote('x'.repeat(500))).toHaveLength(300)
    expect(Takeover.cleanNote('   ')).toBeUndefined()
    expect(Takeover.cleanNote(42)).toBeUndefined()
    expect(Takeover.cleanNote(undefined)).toBeUndefined()
  })
})

describe('hand-back note', () => {
  it('request_user_help returns the note to the model and registers it as a user message', async () => {
    const { h, run, tab, call } = await setup()
    const before = run.userMessages.length
    const waiting = call('request_user_help', { tabId: tab.tabId, reason: 'Please sign in', kind: 'login' })
    await h.waitFor(() => run.takeoverFor(tab.tabId) !== undefined)
    expect(h.rt.handback(run.id, tab.tabId, 'I picked the blue one, continue to checkout')).toBe(true)
    const res = (await waiting) as { ok: boolean; data: { text: string } }
    expect(res.ok).toBe(true)
    expect(res.data.text).toContain('The user left this note: "I picked the blue one, continue to checkout".')
    expect(res.data.text).toContain('fresh snapshot')
    expect(run.userMessages.slice(before)).toEqual(['I picked the blue one, continue to checkout'])
  })

  it('without a note the result is unchanged and no message is added', async () => {
    const { h, run, tab, call } = await setup()
    const before = run.userMessages.length
    const waiting = call('request_user_help', { tabId: tab.tabId, reason: 'CAPTCHA', kind: 'captcha' })
    await h.waitFor(() => run.takeoverFor(tab.tabId) !== undefined)
    h.rt.handback(run.id, tab.tabId)
    const res = (await waiting) as { ok: boolean; data: { text: string } }
    expect(res.data.text).not.toContain('note')
    expect(run.userMessages.length).toBe(before)
  })

  it('a note that is only control characters adds nothing; an over-long one is cut', async () => {
    const { h, run, tab, call } = await setup()
    expect(await call('request_user_help', { tabId: tab.tabId, reason: 'x', kind: 'other' })).toMatchObject({ ok: false, code: 'invalid_args' }) // the run's first "other" is turned back once
    const waiting = call('request_user_help', { tabId: tab.tabId, reason: 'x', kind: 'other' })
    await h.waitFor(() => run.takeoverFor(tab.tabId) !== undefined)
    h.rt.handback(run.id, tab.tabId, 'y'.repeat(900))
    const res = (await waiting) as { data: { text: string } }
    const quoted = res.data.text.match(/note: "(y+)"/)
    expect(quoted?.[1]).toHaveLength(300)
    const w2 = call('request_user_help', { tabId: tab.tabId, reason: 'x', kind: 'other' })
    await h.waitFor(() => run.takeoverFor(tab.tabId) !== undefined)
    const count = run.userMessages.length
    h.rt.handback(run.id, tab.tabId, '\u0000\u0007 \n')
    expect(((await w2) as { data: { text: string } }).data.text).not.toContain('note')
    expect(run.userMessages.length).toBe(count)
  })

  it('campaign UPL-1: "upload the attached file" is turned back once with the upload call (no takeover); asking again goes through', async () => {
    const { h, run, tab, call } = await setup()
    const first = (await call('request_user_help', { tabId: tab.tabId, reason: 'Upload the attached file to the document form and submit it.', kind: 'other' })) as { ok: boolean; code?: string; message?: string }
    expect(first.ok).toBe(false)
    expect(first.code).toBe('invalid_args')
    expect(first.message).toMatch(/call upload with that ref and files: \[/)
    expect(run.takeoverFor(tab.tabId)).toBeUndefined()
    const again = call('request_user_help', { tabId: tab.tabId, reason: 'Upload the attached file to the document form and submit it.', kind: 'other' })
    await h.waitFor(() => run.takeoverFor(tab.tabId) !== undefined)
    h.rt.handback(run.id, tab.tabId)
    expect(((await again) as { ok: boolean }).ok).toBe(true)
  })

  it('the compose channel passes the note through takeover.handback', async () => {
    // the IPC handler reads p.note; the runtime method is what matters
    const { h, run, tab } = await setup()
    expect(h.rt.startTakeover(run.id, tab.tabId)).toBe(true)
    expect(h.rt.handback(run.id, tab.tabId, 'done')).toBe(true)
    expect(run.userMessages.at(-1)).toBe('done')
  })
})

describe('request_user_help without a tabId (RS-9)', () => {
  it('goes to the tab a navigate just opened for this worker (where calls with no tab go), not "several tabs"', async () => {
    const { h, run, tab, call } = await setup()
    const own = h.host.addTab('https://www.saucedemo.test/')
    h.rt.tabs.claim(run, 'root', own.tabId, 'owned')
    expect(await call('request_user_help', { reason: 'Please sign in', kind: 'login' })).toMatchObject({ ok: false, code: 'invalid_args' }) // two tabs, none sent
    run.redirectTabs.set('root', own.tabId)
    run.currentTabs.set('root', own.tabId)
    const waiting = call('request_user_help', { reason: 'Please sign in', kind: 'login' })
    await h.waitFor(() => run.takeoverFor(own.tabId) !== undefined)
    expect(run.takeoverFor(tab.tabId)).toBeUndefined()
    expect(h.rt.handback(run.id, own.tabId)).toBe(true)
    expect(await waiting).toMatchObject({ ok: true })
  })
})
