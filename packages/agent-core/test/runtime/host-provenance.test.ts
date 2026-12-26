// SPDX-License-Identifier: AGPL-3.0-only
// S3 security review (SEC-U2): "the user named this site" must mean the user named THIS host. The old test was a substring test, so a
// user who typed "mybank.com" also "named" mybank.co, ybank.com and every other suffix / prefix of it, and the model-composed-URL egress
// budget (SC-05) did not apply to a lookalike the attacker registered. The host has to appear as a whole host.
import { afterEach, describe, expect, it } from 'vitest'
import type { ToolResult } from '../../src/contracts'
import { hostNamedByUser } from '../../src/runtime/dfacts'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

describe('hostNamedByUser: a whole host, not a piece of one', () => {
  const said = ['Check my balance on mybank.com and tell me the total']
  it('the host or its www form, with the usual punctuation after it, counts', () => {
    expect(hostNamedByUser(said, 'mybank.com')).toBe(true)
    expect(hostNamedByUser(said, 'www.mybank.com')).toBe(true)
    expect(hostNamedByUser(['go to https://mybank.com/login, then wait'], 'mybank.com')).toBe(true)
    expect(hostNamedByUser(['open mybank.com.'], 'mybank.com')).toBe(true)
    expect(hostNamedByUser(['open www.mybank.com'], 'mybank.com')).toBe(true)
  })
  it('a longer TLD, a longer host or a suffix of the name is a different site', () => {
    expect(hostNamedByUser(said, 'mybank.co')).toBe(false)
    expect(hostNamedByUser(said, 'ybank.com')).toBe(false)
    expect(hostNamedByUser(said, 'bank.com')).toBe(false)
    expect(hostNamedByUser(['open mybank.com.evil.net'], 'mybank.com')).toBe(false)
    expect(hostNamedByUser(['open mybank.community'], 'mybank.com')).toBe(false)
    expect(hostNamedByUser(['open notmybank.com'], 'mybank.com')).toBe(false)
  })
  it('nothing for an empty or one-letter host', () => {
    expect(hostNamedByUser(said, '')).toBe(false)
    expect(hostNamedByUser(said, 'a')).toBe(false)
  })
})

const idleAgent = () => fakeAgentFactory((opts) => new Promise<void>((resolve) => { if (opts.signal?.aborted) return resolve(); opts.signal?.addEventListener('abort', () => resolve(), { once: true }) }))
let harnesses: Harness[] = []
afterEach(async () => { for (const h of harnesses) await h.rt.dispose(); harnesses = [] })

async function setup(text: string) {
  const h = makeHarness({ agent: idleAgent(), overrides: { settings: { egressBudget: { softChars: 10, hardChars: 20 } } as never } })
  harnesses.push(h)
  const { run } = await startIdleAgentRun(h, { chatId: 'c1', text })
  const tab = h.host.addTab('https://mybank.com/home', { active: false })
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  const call = (tool: string, args: unknown): Promise<ToolResult> => h.rt.dispatcher.dispatch(run, { tool, args, workerId: 'root', signal: new AbortController().signal })
  return { h, call }
}

describe('SC-05 egress budget applies to a lookalike of a site the user named', () => {
  const LONG = '/collect?d=0123456789012345678901234567890123456789'
  it('the named site is free; its TLD / suffix lookalikes spend the budget (hard block)', async () => {
    const { call } = await setup('Check my balance on mybank.com')
    expect((await call('tabs', { action: 'open', url: `https://mybank.com${LONG}` })).ok).toBe(true)
    const co = await call('tabs', { action: 'open', url: `https://mybank.co${LONG}` })
    expect(co).toMatchObject({ ok: false, code: 'blocked_by_policy' })
    const y = await call('tabs', { action: 'open', url: `https://ybank.com${LONG}` })
    expect(y).toMatchObject({ ok: false, code: 'blocked_by_policy' })
  })
})
