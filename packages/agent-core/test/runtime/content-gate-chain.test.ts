// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-B2 (gap 4.1): "content stays on this computer" also holds when the model FAILS. A task that holds pages of a site that must stay on this computer (a model on this
// computer read them, no OK for a cloud model exists for the site) is never handed to a model that is not on it by the fallback chain, the helpers or a later step: with no model
// left on this computer the task stops with one plain sentence (notice.content_stop). The real agent loop and the real runtime, against scripted models; the primary fails.
import { afterEach, describe, expect, it } from 'vitest'
import type { ActionFacts, ResolvedProvider, ToolResult } from '../../src/contracts'
import { createFallbackModel } from '../../src/providers'
import { createScriptedModel, type MockStep } from '../../src/providers/mock-model'
import { ContentGate, ContentSites, type ContentReader } from '../../src/runtime/content-gate'
import { type Harness, MemStore, makeHarness, realAgentFactory, sleep } from './helpers'

const P = (kind: ResolvedProvider['kind'], model: string, extra: Partial<ResolvedProvider> = {}): ResolvedProvider => ({ id: `${kind}-${model}`, kind, model, apiKey: 'k', ...extra })
const qwen = P('ollama', 'qwen3:14b', { apiKey: undefined })
const sonnet = P('anthropic', 'claude-sonnet-5-5')
const MARK = 'ACCT-4417-SECRET-STATEMENT'
const BANK = 'https://bank-fx.test/statement'
const SHOP = 'https://shop-fx.test/statement'

const cloud: ContentReader = { local: false, kind: 'model', name: 'anthropic/claude-sonnet-5-5' }
const local: ContentReader = { local: true, kind: 'model', name: 'ollama/qwen3:14b' }
const read = (url: string, tabId = 't1'): ActionFacts => ({ tool: 'snapshot', kind: 'snapshot', effect: 'read', tabId, url, origin: new URL(url).origin })
const ok = (text: string): ToolResult => ({ ok: true, delivery: 'done', data: { text } })
const noSignal = () => new AbortController().signal
function gate() {
  const store = new MemStore()
  const sites = new ContentSites(store, () => 1_000)
  return { sites, g: new ContentGate(sites), store }
}

describe('ContentGate: what a task HOLDS (a reader on this computer was handed it)', () => {
  it('a bank page read by a local model: the task holds pages that stay on this computer; an ordinary page does not', async () => {
    const { g } = gate()
    const run = {}
    await g.noteLocalRead({ run, facts: read('https://shop-fx.test/cart'), result: ok('x') })
    expect(g.holdsLocalOnly(run)).toBe(false)
    await g.noteLocalRead({ run, facts: read(BANK), result: ok(MARK) })
    expect(g.holdsLocalOnly(run)).toBe(true)
    expect(g.heldSites(run)).toEqual(['bank-fx.test'])
    expect(g.holdsLocalOnly({})).toBe(false) // another task
  })

  it('an OK for a cloud model on that site (the Rules row, or this task) lifts it; removing the OK brings it back', async () => {
    const { g, sites } = gate()
    const run = {}
    await g.noteLocalRead({ run, facts: read(BANK), result: ok(MARK) })
    sites.set('bank-fx.test', 'allow_cloud')
    expect(g.holdsLocalOnly(run)).toBe(false)
    sites.remove('bank-fx.test')
    expect(g.holdsLocalOnly(run)).toBe(true)
    g.record(run, 'bank-fx.test', 'once')
    expect(g.holdsLocalOnly(run)).toBe(false)
  })

  it('a site the person marked "stays on this computer" counts even when it is not a sensitive site; a listing of the person\'s tabs counts per entry', async () => {
    const { g, sites } = gate()
    sites.set('wiki.example', 'local_only')
    const a = {}
    await g.noteLocalRead({ run: a, facts: read('https://wiki.example/page'), result: ok('x') })
    expect(g.holdsLocalOnly(a)).toBe(true)
    const b = {}
    await g.noteLocalRead({ run: b, facts: { tool: 'tabs', kind: 'tabs', effect: 'read' } as ActionFacts, result: { ok: true, delivery: 'done', data: { tabs: [{ title: 'Home', url: 'https://shop-fx.test/' }, { title: 'Statement', url: BANK }] } } })
    expect(g.holdsLocalOnly(b)).toBe(true)
  })

  it('the redirect target counts: the address the tab shows now decides', async () => {
    const { g } = gate()
    const run = {}
    await g.noteLocalRead({ run, facts: read('https://shop-fx.test/go'), result: ok('x'), tabUrlNow: async () => BANK })
    expect(g.holdsLocalOnly(run)).toBe(true)
  })

  it('a gate that cannot tell what was handed over marks the task as holding (fail closed)', async () => {
    const { g } = gate()
    const run = {}
    await g.noteLocalRead({ run, facts: { ...read(BANK), get tabId(): never { throw new Error('boom') } } as never, result: ok('x') })
    expect(g.holdsLocalOnly(run)).toBe(true)
  })
})

describe('ContentGate.revoke: removing the answer (Rules sheet / Settings)', () => {
  const ask = async () => 'not_now' as const
  const apply = (g: ContentGate, run: object, url = BANK) => g.apply({ run, facts: read(url), result: ok(MARK), reader: cloud, signal: noSignal(), ask })

  it('deletes the row and reaches a RUNNING task at once: an OK it was given is no longer counted, the next page asks again', async () => {
    const { g, sites } = gate()
    const run = {}
    g.record(run, 'bank-fx.test', 'allow') // "Allow for this site": row + this task
    expect(sites.get('bank-fx.test')).toMatchObject({ decision: 'allow_cloud' })
    expect(await apply(g, run)).toMatchObject({ data: { text: MARK } })
    g.revoke('bank-fx.test')
    expect(sites.get('bank-fx.test')).toBeUndefined()
    expect(g.stays('bank-fx.test', run)).toBe('ask')
    expect(await apply(g, run)).toMatchObject({ data: { withheld: true } }) // asked again (answer: not now)
  })

  it('also ends a task-only OK ("Allow this task") and a later OK starts a fresh one', async () => {
    const { g } = gate()
    const run = {}
    g.record(run, 'bank-fx.test', 'once')
    expect(g.stays('bank-fx.test', run)).toBe('no')
    g.revoke('bank-fx.test')
    expect(g.stays('bank-fx.test', run)).toBe('ask')
    g.record(run, 'bank-fx.test', 'once')
    expect(g.stays('bank-fx.test', run)).toBe('no')
  })

  it('removing a "stays on this computer" row puts the site back to the default', () => {
    const { g, sites } = gate()
    sites.set('wiki.example', 'local_only')
    expect(g.stays('wiki.example')).toBe('never')
    g.revoke('wiki.example')
    expect(g.stays('wiki.example')).toBe('no')
    expect(sites.list()).toEqual([])
  })
})

// ---- the real runtime, the primary model fails -----------------------------------------------------------------------------------------------------------
let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

/** A chain [qwen (on this computer), sonnet (cloud)]. The harness's `models` hands the runtime a real fallback model built with the filter the runtime passes. */
function chainHarness(steps: { local: MockStep[]; cloud: MockStep[] }, over: { helper?: boolean } = {}) {
  const made: Record<string, ReturnType<typeof createScriptedModel>> = {}
  const createModel = (p: ResolvedProvider) => (made[p.id] ??= createScriptedModel({ steps: p.id === qwen.id ? steps.local : steps.cloud })).model
  const h = makeHarness({
    agent: realAgentFactory,
    overrides: {
      contentPolicy: { isLocal: (p) => p.kind === 'ollama' },
      ...(over.helper ? { settings: { helperProviderId: () => 'helper-cloud' } as never } : {}),
      models: async (_role, providerId, opts) =>
        providerId === 'helper-cloud'
          ? { ok: true, model: createModel({ ...sonnet, id: 'helper-cloud' }) as never, provider: { ...sonnet, id: 'helper-cloud' } }
          : {
              ok: true,
              model: createFallbackModel([qwen, sonnet], { createModel, ...(opts?.allow ? { allow: opts.allow } : {}), ...(opts?.onRefused ? { onRefused: opts.onRefused } : {}), ...(opts?.onSwitch ? { onSwitch: opts.onSwitch } : {}) }) as never,
              provider: qwen,
            },
    },
  })
  hs.push(h)
  return { h, made }
}
const notices = (h: Harness) => h.events.filter((e) => e.type === 'notice').map((e) => (e as unknown as { tpl: string }).tpl)
const FAIL: MockStep = { error: 'overloaded', statusCode: 503 }
const readPage: MockStep = { text: 'Reading the page.', toolCalls: [{ name: 'snapshot', args: {} }] }

async function run(h: Harness, url: string) {
  const tab = h.host.addTab(url, { active: true })
  h.world.pageText.set(tab.tabId, `Statement for the account. ${MARK}. Balance 12,000.`)
  const started = await h.rt.send({ chatId: 'chat-1', text: 'Summarize this page' })
  await h.waitFor(() => !h.runObj(started.runId).isLive(), 15_000)
  return started.runId
}

describe('the model fails after a model on this computer read a bank page', () => {
  it('the cloud model in the chain is never used: no request carries the page, the task stops with ONE sentence (notice.content_stop), no retry, no switch notice', async () => {
    const { h, made } = chainHarness({ local: [readPage, FAIL, FAIL, FAIL, FAIL], cloud: [{ text: 'Here is what the statement says.' }] })
    const id = await run(h, BANK)
    expect(made[sonnet.id]?.callCount ?? 0).toBe(0)
    for (const c of made[sonnet.id]?.calls ?? []) expect(JSON.stringify(c)).not.toContain(MARK)
    const n = notices(h)
    expect(n.filter((t) => t === 'notice.content_stop')).toHaveLength(1)
    expect(n).not.toContain('notice.model_switched')
    expect(n).not.toContain('notice.provider_retry')
    expect(n).not.toContain('notice.run_failed')
    expect(h.runObj(id).state).toBe('error')
    expect(h.events.filter((e) => e.type === 'approval.requested')).toHaveLength(0) // no question: nothing to ask, the answer is "no"
  })

  it('the same failure on an ordinary site: the chain falls back to the cloud model as before', async () => {
    const { h, made } = chainHarness({ local: [readPage, FAIL, FAIL, FAIL, FAIL], cloud: [{ text: 'Done.' }] })
    const id = await run(h, SHOP)
    expect(made[sonnet.id]?.callCount).toBeGreaterThanOrEqual(1)
    expect(notices(h)).toContain('notice.model_switched')
    expect(notices(h)).not.toContain('notice.content_stop')
    expect(h.runObj(id).state).toBe('done')
  })

  it('a site the person allowed for a cloud model (a saved answer) does not hold the task: the chain may fall back', async () => {
    const { h, made } = chainHarness({ local: [readPage, FAIL, FAIL, FAIL, FAIL], cloud: [{ text: 'Done.' }] })
    h.store.repo<{ id: string; decision: string; at: number }>('content_sites').put({ id: 'bank-fx.test', decision: 'allow_cloud', at: 1 })
    const id = await run(h, BANK)
    expect(made[sonnet.id]?.callCount).toBeGreaterThanOrEqual(1)
    expect(notices(h)).not.toContain('notice.content_stop')
    expect(h.runObj(id).state).toBe('done')
  })
})

describe('after a fallback the model in use is the reader (a cloud model that took over reads pages through the gate, not as a local one)', () => {
  it('contentReaderOf follows the chain: local first, the cloud model once it took over', async () => {
    const { h } = chainHarness({ local: [readPage, FAIL, FAIL, FAIL, FAIL], cloud: [{ hang: true }] })
    const tab = h.host.addTab(SHOP, { active: true })
    h.world.pageText.set(tab.tabId, 'An ordinary page.')
    const started = await h.rt.send({ chatId: 'chat-1', text: 'Summarize this page' })
    const readerOf = async () => (await (h.rt as unknown as { contentReaderOf(r: unknown, w: string): Promise<ContentReader> }).contentReaderOf(h.runObj(started.runId), 'root'))
    expect(await readerOf()).toMatchObject({ local: true, name: 'ollama/qwen3:14b' })
    await h.waitFor(() => notices(h).includes('notice.model_switched'), 8000)
    expect(await readerOf()).toMatchObject({ local: false, name: 'anthropic/claude-sonnet-5-5' })
    h.rt.stop(started.runId, 'user')
    await h.waitFor(() => !h.runObj(started.runId).isLive(), 8000)
  })
})

describe('parallel helpers take the same filtered choice', () => {
  it('a cloud helper model is not used by a task that holds pages that stay on this computer (it uses the run\'s own model on this computer)', async () => {
    const { h } = chainHarness({ local: [readPage, { hang: true }], cloud: [{ text: 'x' }] }, { helper: true })
    const tab = h.host.addTab(BANK, { active: true })
    h.world.pageText.set(tab.tabId, `Statement ${MARK}`)
    const started = await h.rt.send({ chatId: 'chat-1', text: 'Summarize this page' })
    const helperOf = async () => (await (h.rt as unknown as { helperModelFor(r: unknown): Promise<{ ok: boolean; provider: ResolvedProvider }> }).helperModelFor(h.runObj(started.runId)))
    await h.waitFor(() => h.runObj(started.runId).state === 'running' && h.steps(started.runId).length >= 1, 8000)
    await sleep(50)
    expect((await helperOf()).provider.kind).toBe('ollama') // a local read marked the task
    h.rt.stop(started.runId, 'user')
    await h.waitFor(() => !h.runObj(started.runId).isLive(), 8000)
  })

  it('an ordinary task keeps the person\'s helper model', async () => {
    const { h } = chainHarness({ local: [readPage, { hang: true }], cloud: [{ text: 'x' }] }, { helper: true })
    const tab = h.host.addTab(SHOP, { active: true })
    h.world.pageText.set(tab.tabId, 'An ordinary page.')
    const started = await h.rt.send({ chatId: 'chat-1', text: 'Summarize this page' })
    await h.waitFor(() => h.steps(started.runId).length >= 1, 8000)
    const helper = await (h.rt as unknown as { helperModelFor(r: unknown): Promise<{ ok: boolean; provider: ResolvedProvider }> }).helperModelFor(h.runObj(started.runId))
    expect(helper.provider.id).toBe('helper-cloud')
    h.rt.stop(started.runId, 'user')
    await h.waitFor(() => !h.runObj(started.runId).isLive(), 8000)
  })
})
