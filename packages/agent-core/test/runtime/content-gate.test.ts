// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-B, gap 4.1 (council 111 top-10 #6): "Content stays on this computer" (runtime/content-gate.ts). The gate's own rules, and the proof that no page
// content of such a site reaches a request to a model that is not on this computer: the real agent loop is driven against a scripted cloud model and the
// test fails if a marker of the page appears in ANY request it received.
import { afterEach, describe, expect, it } from 'vitest'
import type { ActionFacts, ToolResult } from '../../src/contracts'
import { ContentGate, ContentSites, siteKeyOf, WITHHELD_FOR_MODEL, type ContentReader } from '../../src/runtime/content-gate'
import { type Harness, MemStore, makeHarness, scriptedModel, realAgentFactory, sleep } from './helpers'

const cloud: ContentReader = { local: false, kind: 'model', name: 'anthropic/claude-sonnet-5-5' }
const local: ContentReader = { local: true, kind: 'model', name: 'ollama/qwen3:8b' }
const MARK = 'ACCT-4417-SECRET-STATEMENT'

const read = (url: string, tabId = 't1'): ActionFacts => ({ tool: 'snapshot', kind: 'snapshot', effect: 'read', tabId, url, origin: new URL(url).origin })
const ok = (text: string): ToolResult => ({ ok: true, delivery: 'done', data: { text } })
const run = {}

function gate() {
  const store = new MemStore()
  const sites = new ContentSites(store, () => 1_000)
  return { sites, g: new ContentGate(sites), store }
}
const apply = (g: ContentGate, i: { facts: ActionFacts; result?: ToolResult; reader?: ContentReader; answer?: 'allow' | 'once' | 'local' | 'not_now'; signal?: AbortSignal; r?: object }) => {
  const asked: string[] = []
  const p = g.apply({
    run: i.r ?? run,
    facts: i.facts,
    result: i.result ?? ok(MARK),
    reader: i.reader ?? cloud,
    signal: i.signal ?? new AbortController().signal,
    ask: async (site) => {
      asked.push(site)
      return i.answer ?? 'not_now'
    },
  })
  return { p, asked }
}

describe('siteKeyOf', () => {
  it('is the registrable site, with private suffixes honoured; empty for a page that is not on the web', () => {
    expect(siteKeyOf('https://secure.bank.example.co.uk/x')).toBe('example.co.uk')
    expect(siteKeyOf('https://alice.github.io/')).toBe('alice.github.io')
    expect(siteKeyOf('http://127.0.0.1:8080/')).toBe('127.0.0.1')
    expect(siteKeyOf('chrome://settings')).toBe('')
    expect(siteKeyOf(undefined)).toBe('')
  })
})

describe('ContentGate: the default is the engine\'s own sensitive-site classification, no second list', () => {
  it('asks for banking, finance, payments, crypto and health sites, and for nothing else', () => {
    const { g } = gate()
    for (const host of ['bank-fx.test', 'chase.com', 'paypal.com', 'coinbase.com', 'mychart.org', 'barclays.co.uk', 'patient-portal.example']) expect(g.stays(siteKeyOf(`https://${host}/`)), host).toBe('ask')
    for (const host of ['en.wikipedia.org', 'shop-fx.test', 'example.com', 'github.com']) expect(g.stays(siteKeyOf(`https://${host}/`)), host).toBe('no')
  })

  it('a site the person marked "stays local" is never sent to a cloud model; "allow" lifts the default', () => {
    const { g, sites } = gate()
    sites.set('wiki.example', 'local_only')
    expect(g.stays('wiki.example')).toBe('never')
    sites.set('chase.com', 'allow_cloud')
    expect(g.stays('chase.com')).toBe('no')
    sites.remove('chase.com')
    expect(g.stays('chase.com')).toBe('ask')
  })
})

describe('ContentGate.apply: for a reader that is not on this computer', () => {
  it('an ordinary site passes untouched and asks nothing', async () => {
    const { g } = gate()
    const { p, asked } = apply(g, { facts: read('https://en.wikipedia.org/wiki/Lyon') })
    expect(await p).toMatchObject({ ok: true, data: { text: MARK } })
    expect(asked).toEqual([])
  })

  it('a bank page asks ONCE; "Allow for this site" lets it through and is remembered in the rules (the next task asks nothing)', async () => {
    const { g, sites } = gate()
    const a = apply(g, { facts: read('https://secure.chase.com/accounts'), answer: 'allow' })
    expect(await a.p).toMatchObject({ ok: true, data: { text: MARK } })
    expect(a.asked).toEqual(['chase.com'])
    expect(sites.get('chase.com')).toMatchObject({ decision: 'allow_cloud' })
    const later = apply(g, { facts: read('https://secure.chase.com/accounts'), r: {}, answer: 'not_now' })
    expect(await later.p).toMatchObject({ data: { text: MARK } })
    expect(later.asked).toEqual([])
  })

  it('"Not now" replaces the page by one fixed sentence (the step\'s own outcome is kept) and is not asked again in this task', async () => {
    const { g, sites } = gate()
    const a = apply(g, { facts: read('https://secure.chase.com/accounts'), answer: 'not_now' })
    const out = await a.p
    expect(out).toMatchObject({ ok: true, delivery: 'done', data: { text: WITHHELD_FOR_MODEL('chase.com', false), withheld: true } })
    expect(JSON.stringify(out)).not.toContain(MARK)
    expect(sites.get('chase.com')).toBeUndefined() // not remembered: another task asks again
    const again = apply(g, { facts: read('https://secure.chase.com/other'), answer: 'allow' })
    expect(await again.p).toMatchObject({ data: { withheld: true } })
    expect(again.asked).toEqual([])
  })

  it('"Use a local model" is remembered as never-to-a-cloud-model, and this result is withheld', async () => {
    const { g, sites } = gate()
    const a = apply(g, { facts: read('https://secure.chase.com/accounts'), answer: 'local' })
    expect(await a.p).toMatchObject({ data: { withheld: true } })
    expect(sites.get('chase.com')).toMatchObject({ decision: 'local_only' })
    const next = apply(g, { facts: read('https://secure.chase.com/x'), r: {}, answer: 'allow' })
    expect(await next.p).toMatchObject({ data: { withheld: true } })
    expect(next.asked).toEqual([]) // never: no question to word around
  })

  it('"Allow this task" (the phone) lets the task read it without remembering it', async () => {
    const { g, sites } = gate()
    const a = apply(g, { facts: read('https://secure.chase.com/accounts'), answer: 'once' })
    expect(await a.p).toMatchObject({ data: { text: MARK } })
    expect(sites.get('chase.com')).toBeUndefined()
  })

  it('two workers (or a prefetch and the model) reading at once share ONE question', async () => {
    const { g } = gate()
    let release: (a: 'allow') => void = () => undefined
    const gateAsk = new Promise<'allow'>((r) => (release = r))
    let asks = 0
    const input = (): Parameters<ContentGate['apply']>[0] => ({ run, facts: read('https://secure.chase.com/accounts'), result: ok(MARK), reader: cloud, signal: new AbortController().signal, ask: () => (asks++, gateAsk) })
    const [a, b] = [g.apply(input()), g.apply(input())]
    await sleep(5)
    release('allow')
    expect(await a).toMatchObject({ data: { text: MARK } })
    expect(await b).toMatchObject({ data: { text: MARK } })
    expect(asks).toBe(1)
  })

  it('a call that is cancelled (a prefetch out of time) stops waiting and gets the sentence; the question stays open for the next call', async () => {
    const { g } = gate()
    let release: (a: 'allow') => void = () => undefined
    const pending = new Promise<'allow'>((r) => (release = r))
    const ac = new AbortController()
    const first = g.apply({ run, facts: read('https://secure.chase.com/a'), result: ok(MARK), reader: cloud, signal: ac.signal, ask: () => pending })
    await sleep(5)
    ac.abort()
    expect(await first).toMatchObject({ data: { withheld: true } })
    const second = g.apply({ run, facts: read('https://secure.chase.com/a'), result: ok(MARK), reader: cloud, signal: new AbortController().signal, ask: () => pending })
    release('allow')
    expect(await second).toMatchObject({ data: { text: MARK } })
  })

  it('also covers a page the tab moved to (a redirect), an error that could name a control, and a site named only by the destination', async () => {
    const { g } = gate()
    const moved = await g.apply({ run, facts: read('https://news.example/a'), result: ok(MARK), reader: cloud, signal: new AbortController().signal, tabUrlNow: async () => 'https://secure.chase.com/accounts', ask: async () => 'not_now' })
    expect(moved).toMatchObject({ data: { withheld: true } })
    const err = await g.apply({ run: {}, facts: read('https://secure.chase.com/x'), result: { ok: false, delivery: 'not_sent', code: 'element_not_found', message: `No button named "Wire ${MARK}"`, retryable: false }, reader: cloud, signal: new AbortController().signal, ask: async () => 'not_now' })
    expect(JSON.stringify(err)).not.toContain(MARK)
    const nav = await g.apply({ run: {}, facts: { tool: 'navigate', kind: 'navigate', effect: 'read', tabId: 't1', url: 'https://news.example/a', destinationUrl: 'https://secure.chase.com/' }, result: ok(MARK), reader: cloud, signal: new AbortController().signal, ask: async () => 'not_now' })
    expect(nav).toMatchObject({ data: { withheld: true } })
  })

  it('an outside / hosted agent is a reader that is not here, whatever its name', async () => {
    const { g } = gate()
    const a = apply(g, { facts: read('https://secure.chase.com/accounts'), reader: { local: false, kind: 'agent', name: 'Claude Code' }, answer: 'not_now' })
    expect(await a.p).toMatchObject({ data: { withheld: true } })
    expect(a.asked).toEqual(['chase.com'])
  })

  it('tab lists, history and bookmarks lose only the entries of such sites (no question), and a local model sees everything', async () => {
    const { g } = gate()
    const data = { tabs: [{ id: 't1', url: 'https://secure.chase.com/accounts/4417', title: `Statement ${MARK}` }, { id: 't2', url: 'https://en.wikipedia.org/wiki/Lyon', title: 'Lyon - Wikipedia' }] }
    const listing: ActionFacts = { tool: 'tabs', kind: 'tabs', effect: 'read', origin: 'acira:tabs' }
    const out = (await g.apply({ run, facts: listing, result: { ok: true, delivery: 'done', data }, reader: cloud, signal: new AbortController().signal, ask: async () => 'allow' })) as Extract<ToolResult, { ok: true }>
    const text = JSON.stringify(out.data)
    expect(text).not.toContain(MARK)
    expect(text).not.toContain('4417')
    expect(text).toContain('Lyon - Wikipedia')
    const history: ActionFacts = { tool: 'history_search', kind: 'meta', effect: 'read', origin: 'acira:browser-data', untrusted: true }
    const h = (await g.apply({ run, facts: history, result: { ok: true, delivery: 'done', data: { results: [{ url: 'https://secure.chase.com/a', title: MARK }] } }, reader: cloud, signal: new AbortController().signal, ask: async () => 'allow' })) as Extract<ToolResult, { ok: true }>
    expect(JSON.stringify(h.data)).not.toContain(MARK)
    const all = (await g.apply({ run, facts: listing, result: { ok: true, delivery: 'done', data }, reader: local, signal: new AbortController().signal, ask: async () => 'allow' })) as Extract<ToolResult, { ok: true }>
    expect(JSON.stringify(all.data)).toContain(MARK)
  })

  it('a reader on this computer passes everything, bank pages included, with no question', async () => {
    const { g } = gate()
    const a = apply(g, { facts: read('https://secure.chase.com/accounts'), reader: local })
    expect(await a.p).toMatchObject({ data: { text: MARK } })
    expect(a.asked).toEqual([])
  })
})

describe('ContentGate.contentBlocked: the safety check\'s investigators', () => {
  it('are kept off a page that stays local unless they are on this computer', () => {
    const { g } = gate()
    const f = read('https://secure.chase.com/accounts')
    expect(g.contentBlocked(f, false)).toBe(true)
    expect(g.contentBlocked(f, true)).toBe(false)
    expect(g.contentBlocked(read('https://shop-fx.test/cart'), false)).toBe(false)
  })
})

// ---- the real agent loop against a scripted cloud model --------------------------------------------------------------------------------------------------
let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

async function runLoop(url: string, answer: 'always_site' | 'deny' | 'none' | 'allow_task', over: { reader?: 'cloud' | 'local' } = {}) {
  const scripted = scriptedModel([
    { text: 'Reading the page.', toolCalls: [{ name: 'snapshot', args: {} }] },
    { text: 'Done reading.' },
  ])
  const h = makeHarness({
    model: scripted.model,
    agent: realAgentFactory,
    overrides: {
      // the harness's provider is a cloud one ('anthropic') unless the test says its model runs on this computer
      contentPolicy: { isLocal: () => over.reader === 'local' },
    },
  })
  hs.push(h)
  const tab = h.host.addTab(url, { active: true })
  h.world.pageText.set(tab.tabId, `Statement for the account. ${MARK}. Balance 12,000.`)
  const started = await h.rt.send({ chatId: 'chat-1', text: 'Summarize this page' })
  const asked: string[] = []
  if (answer !== 'none') {
    for (let i = 0; i < 200 && !h.rt.approvals.pending(started.runId).some((a) => a.tpl === 'approval.content_site'); i++) await sleep(10)
    const q = h.rt.approvals.pending(started.runId).find((a) => a.tpl === 'approval.content_site')
    if (q) {
      asked.push(q.tpl)
      h.rt.answerApproval({ id: q.id, choice: answer, via: 'panel' })
    }
  }
  await h.waitFor(() => !h.runObj(started.runId).isLive(), 8000)
  const prompts = scripted.calls.map((c) => JSON.stringify(c.prompt ?? c))
  const questions = h.events.filter((e) => e.type === 'approval.requested').length
  return { h, scripted, prompts, asked, questions, runId: started.runId }
}

describe('the real agent loop against a scripted cloud model: page content of a site that stays local never reaches a request', () => {
  it('Not now: the marker is in NO request the model received; the model got the fixed sentence', async () => {
    const r = await runLoop('https://bank-fx.test/statement', 'deny')
    expect(r.asked).toEqual(['approval.content_site'])
    expect(r.prompts.length).toBeGreaterThanOrEqual(2)
    for (const p of r.prompts) expect(p).not.toContain(MARK)
    expect(r.prompts.join('\n')).toContain('is not shown to you')
  })

  it('nobody answers (the run is stopped): the marker is still in no request', async () => {
    const scripted = scriptedModel([{ text: 'Reading the page.', toolCalls: [{ name: 'snapshot', args: {} }] }, { text: 'Done.' }])
    const h = makeHarness({ model: scripted.model, agent: realAgentFactory, overrides: { contentPolicy: { isLocal: () => false } } })
    hs.push(h)
    const tab = h.host.addTab('https://bank-fx.test/statement', { active: true })
    h.world.pageText.set(tab.tabId, `Statement ${MARK}`)
    const started = await h.rt.send({ chatId: 'chat-1', text: 'Summarize this page' })
    for (let i = 0; i < 200 && h.rt.approvals.pending(started.runId).length === 0; i++) await sleep(10)
    h.rt.stop(started.runId, 'user')
    await h.waitFor(() => !h.runObj(started.runId).isLive(), 8000)
    for (const c of scripted.calls) expect(JSON.stringify(c.prompt ?? c)).not.toContain(MARK)
  })

  it('Allow for this site: the model reads it, and the site is remembered (the next task asks nothing)', async () => {
    const r = await runLoop('https://bank-fx.test/statement', 'always_site')
    expect(r.prompts.join('\n')).toContain(MARK)
    const rules = r.h.store.repo<{ id: string; decision: string }>('content_sites').list()
    expect(rules).toMatchObject([{ id: 'bank-fx.test', decision: 'allow_cloud' }])
  })

  it('an ordinary site: zero questions, the model reads it', async () => {
    const r = await runLoop('https://shop-fx.test/statement', 'none')
    expect(r.prompts.join('\n')).toContain(MARK)
    expect(r.h.events.filter((e) => e.type === 'approval.requested')).toHaveLength(0)
  })

  it('a model on this computer reads a bank page with no question at all', async () => {
    const r = await runLoop('https://bank-fx.test/statement', 'none', { reader: 'local' })
    expect(r.prompts.join('\n')).toContain(MARK)
    expect(r.h.events.filter((e) => e.type === 'approval.requested')).toHaveLength(0)
  })
})
