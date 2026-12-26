// SPDX-License-Identifier: AGPL-3.0-only
// DEMO-C4: the identical-read stub through the real dispatcher with the results as the model gets them, in the untrusted envelope whose per-call tag is different every time (and with a
// spilled output whose id is different every time). Before: the stub never matched in a real run (the unit tests fed it text without the envelope). After: an unchanged page read twice
// is stubbed; a changed page, another question, a read after an action on the page, a short page are shown in full; the envelope itself is untouched in what the model sees.
import { afterEach, describe, expect, it } from 'vitest'
import type { ToolResult } from '../../src/contracts'
import { STUB_MIN_CHARS, ToolGuards, stableResultText, stubOf } from '../../src/runtime/loop-guards'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

const idleAgent = () => fakeAgentFactory((opts) => new Promise<void>((resolve) => { if (opts.signal?.aborted) return resolve(); opts.signal?.addEventListener('abort', () => resolve(), { once: true }) }))
const BIG = `Release table. ${'RHEL 9 full support until 2027, maintenance until 2032. '.repeat(30)}`
const STUB = /identical to your call a moment ago/

async function setup() {
  const h = makeHarness({ agent: idleAgent() })
  hs.push(h)
  const { run } = await startIdleAgentRun(h)
  const tab = h.host.addTab('https://docs.test/rhel')
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  h.world.pageText.set(tab.tabId, BIG)
  h.world.elements.set('next', { role: 'button', name: 'Next', backendNodeId: 1 })
  const call = (tool: string, args: unknown): Promise<ToolResult> => h.rt.dispatcher.dispatchFor(run)({ tool, args, workerId: 'root', signal: new AbortController().signal })
  return { h, run, tab, call }
}
const text = (r: ToolResult): string => (r.ok ? String((r.data as { text?: string }).text ?? '') : r.message)
const tagOf = (t: string): string => /\[UNTRUSTED origin=\S+ tag=([0-9a-f]+)\]/.exec(t)?.[1] ?? ''

describe('DEMO-C4: the identical-read stub with enveloped results', () => {
  it('an unchanged page read twice: the 2nd read is the short stub; the 1st read is still wrapped as untrusted', async () => {
    const { tab, call } = await setup()
    const first = text(await call('snapshot', { tab: tab.tabId }))
    const second = text(await call('snapshot', { tab: tab.tabId }))
    expect(first).toMatch(/^\[UNTRUSTED origin=\S+ tag=[0-9a-f]{12}\]\n/)
    expect(first).toMatch(/\n\[\/UNTRUSTED tag=[0-9a-f]{12}\]/)
    expect(first).toContain('RHEL 9 full support')
    expect(second).toMatch(STUB)
    expect(second.length).toBeLessThan(400)
  })

  it('the two enveloped results really carry different tags (what made the old hash differ)', async () => {
    const { h, tab, call } = await setup()
    const a = text(await call('snapshot', { tab: tab.tabId }))
    h.world.pageText.set(tab.tabId, `${BIG}!`) // a changed page is shown in full, wrapped with its own tag
    const b = text(await call('snapshot', { tab: tab.tabId }))
    expect(tagOf(a)).not.toBe('')
    expect(tagOf(b)).not.toBe('')
    expect(tagOf(a)).not.toBe(tagOf(b))
  })

  it('NEG: the page really changed between the two reads: shown in full, not stubbed', async () => {
    const { h, tab, call } = await setup()
    await call('snapshot', { tab: tab.tabId })
    h.world.pageText.set(tab.tabId, BIG.replace('2027', '2028'))
    const second = text(await call('snapshot', { tab: tab.tabId }))
    expect(second).not.toMatch(STUB)
    expect(second).toContain('until 2028')
  })

  it('NEG: after an action on the page (even one that left the text equal) the next read is shown in full', async () => {
    const { tab, call } = await setup()
    await call('snapshot', { tab: tab.tabId })
    await call('act', { tab: tab.tabId, kind: 'click', ref: 'next' })
    const second = text(await call('snapshot', { tab: tab.tabId }))
    expect(second).not.toMatch(STUB)
    expect(second).toContain('RHEL 9 full support')
    // and the one after that is an identical read with nothing in between again
    expect(text(await call('snapshot', { tab: tab.tabId }))).toMatch(STUB)
  })

  it('NEG: another question (other arguments) or another page is shown in full', async () => {
    const { run, tab, call } = await setup()
    await call('snapshot', { tab: tab.tabId })
    expect(text(await call('snapshot', { tab: tab.tabId, mode: 'full' }))).not.toMatch(STUB)
    expect(text(await call('snapshot', { tab: tab.tabId, maxTokens: 6000 }))).not.toMatch(STUB)
    expect(run.stuck).toBe(false)
  })

  it('NEG: a short page is never stubbed', async () => {
    const { h, tab, call } = await setup()
    h.world.pageText.set(tab.tabId, 'tiny page')
    await call('snapshot', { tab: tab.tabId })
    expect(text(await call('snapshot', { tab: tab.tabId }))).not.toMatch(STUB)
  })
})

describe('DEMO-C4: ToolGuards with the envelope and the spill note as a real run produces them', () => {
  const env = (tag: string, body: string, id = 'o1'): string =>
    `[UNTRUSTED origin=https://docs.test tag=${tag}]\n${body}\n[/UNTRUSTED tag=${tag}]\n[Output too long for the conversation. Read more with read_output {"id":"${id}","from":500}, or search it with read_output {"id":"${id}","grep":"word"}.]`
  const body = 'x'.repeat(STUB_MIN_CHARS + 10)

  it('stableResultText leaves out the tag and the spill id only', () => {
    expect(stableResultText(env('aaaaaaaaaaaa', 'hello', 'o7'))).toBe(stableResultText(env('bbbbbbbbbbbb', 'hello', 'o12')))
    expect(stableResultText(env('aaaaaaaaaaaa', 'hello'))).not.toBe(stableResultText(env('aaaaaaaaaaaa', 'hellp')))
  })

  it('same content under another tag and spill id is a repeat; different content under another tag is not', () => {
    const g = new ToolGuards()
    const run = {}
    const first = env('0123456789ab', body, 'o1')
    expect(g.stubFor(run, 'root', 'read', 'a', first)).toBeUndefined()
    expect(g.stubFor(run, 'root', 'read', 'a', env('fedcba987654', body, 'o2'))).toBe(stubOf('read', first.length, 'a'))
    expect(g.stubFor(run, 'root', 'read', 'a', env('00112233445566'.slice(0, 12), `${body}y`, 'o3'))).toBeUndefined()
  })

  it('an action of the worker drops what it read; another worker\'s reads stay', () => {
    const g = new ToolGuards()
    const run = {}
    g.stubFor(run, 'root', 'read', 'a', env('0123456789ab', body))
    g.stubFor(run, 'w1', 'read', 'a', env('0123456789ab', body))
    g.recordTool(run, 'root', { tool: 'act', ok: true, argsSig: '{}' })
    expect(g.stubFor(run, 'root', 'read', 'a', env('aaaaaaaaaaaa', body))).toBeUndefined()
    expect(g.stubFor(run, 'w1', 'read', 'a', env('bbbbbbbbbbbb', body))).toMatch(STUB)
  })
})
