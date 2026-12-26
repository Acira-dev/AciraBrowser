// SPDX-License-Identifier: AGPL-3.0-only
// SPEED1 (real runs REAL35 / REAL36): a click said "Page navigated to <A>"; 8 to 11 s later the model read and extracted on the tab and the tab was on <B>, the page the click came from (the shell had walked it
// back). `extract` read <B> without a word (18 s, three wrong rows saved), the model went back and extracted again. Now: the step that ends on a page (act, navigate) notes WHERE the tab is; `extract` on
// that tab compares the tab's address with it (host + path: a query or a #fragment is not another page) and, when the tab is on another page, says so in one sentence, sends nothing to the model and saves
// nothing; the second call goes ahead. Same page (the fast run): no new word, no extra step, the answer is byte for byte what it was.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import { RunTally } from '../../src/agent/tally'
import type { ToolContext, ToolResult } from '../../src/contracts'
import { WALK_TIMING, createExtractTools, type ExtractToolHost } from '../../src/runtime/extract-tools'
import { createBrowserTools } from '../../src/tools'
import { landingOf, noteLanding } from '../../src/tools/landing'
import { FakeTransport, makeCtx, makeHost, pageResponder, tab } from '../tools/fakes'

const was = { settleMs: WALK_TIMING.settleMs, minGapMs: WALK_TIMING.minGapMs, lanes: WALK_TIMING.lanes, requests: WALK_TIMING.requests, retrySettleMs: WALK_TIMING.retrySettleMs }
beforeEach(() => {
  WALK_TIMING.settleMs = 0
  WALK_TIMING.minGapMs = 0
  WALK_TIMING.retrySettleMs = 0
  WALK_TIMING.lanes = 1
  WALK_TIMING.requests = 3
})
afterEach(() => Object.assign(WALK_TIMING, was))

const SCHEMA = [{ name: 'title', type: 'string' }, { name: 'price', type: 'number' }]
const FULL = 'Results\nBOOK|Mouse A|10|4\nBOOK|Mouse B|12|4\nBOOK|Mouse C|8|4\nBOOK|Mouse D|9|3'
const ASK = { instruction: 'the title and price of every book', schema: SCHEMA, key: 'offer' }
const LISTING = 'https://shop.test/p/pl?N=101702349%20600009584'
const norm = (t: string): string => t.replace(/tag=[0-9a-f]+/g, 'tag=X') // the envelope tag is random per answer
const LANDING = 'https://shop.test/Keyboard-Mouse/Category/ID-234?cm_sp=redirect'

function rig(startUrl: string) {
  const state = { url: startUrl, reads: 0, asked: 0 }
  const run = { tally: new RunTally(), budget: { exceeded: () => undefined, costExceeded: () => undefined, wrapUpReason: () => undefined }, isLive: () => true }
  const host: ExtractToolHost = {
    findRun: () => run as never,
    async dispatch(): Promise<ToolResult> {
      state.reads++
      return { ok: true, delivery: 'done', data: { text: `[UNTRUSTED origin=https://shop.test tag=ab12]\n${FULL}\n[/UNTRUSTED tag=ab12]` } }
    },
    async structured(_run, _worker, req) {
      state.asked++
      const rows = [...req.prompt.matchAll(/BOOK\|([^|\n]+)\|([\d.]+)\|(\d)/g)].map((m) => ({ title: m[1], price: Number(m[2]) }))
      return { ok: true, value: { rows, not_found: null }, usage: { inputTokens: 1, outputTokens: 1 } } as never
    },
  }
  const tools = createExtractTools(host)
  const ctx = {
    host: { getTab: async () => ({ tabId: 't1', url: state.url }), listTabs: async () => [{ tabId: 't1', url: state.url }] },
    runId: 'r1',
    workerId: 'root',
    signal: new AbortController().signal,
    canUseTab: () => true,
    claimTab: () => undefined,
  } as unknown as ToolContext
  const extract = async (args: Record<string, unknown> = {}): Promise<{ ok: boolean; text: string; data: Record<string, unknown> }> => {
    const tool = tools.find((t) => t.name === 'extract')!
    const res = (await tool.run(ctx, tool.inputSchema.parse({ tab: 't1', ...ASK, ...args }) as never, {} as never)) as ToolResult
    return { ok: res.ok, text: res.ok ? String((res.data as { text: string }).text) : res.message, data: res.ok ? (res.data as Record<string, unknown>) : {} }
  }
  return { state, run, ctx, extract }
}

describe('extract: the tab is not where the last step ended (SPEED1)', () => {
  it('the tab is on another page than the one the last step reported: one sentence naming both, no model call, nothing saved; the second call goes ahead', async () => {
    const r = rig(LANDING)
    noteLanding(r.ctx, 't1', LISTING)
    const first = await r.extract()
    expect(first.ok).toBe(true)
    expect(first.text).toContain(`"https://shop.test/Keyboard-Mouse/Category/ID-234"`) // RULED 15 Dec 2026 (the team, SEC-R55 record: the line names origin + path, no query or fragment)
    expect(first.text).toContain(`"https://shop.test/p/pl"`) // RULED 15 Dec 2026 (the team, SEC-R55 record: the line names origin + path, no query or fragment)
    expect(first.text).toContain('Nothing was extracted or saved.')
    expect(first.text).toContain('call extract again')
    expect(first.data.moved).toBe(true)
    expect(r.state.reads).toBe(0)
    expect(r.state.asked).toBe(0)
    expect(r.run.tally.size).toBe(0)
    const second = await r.extract()
    expect(second.text).toMatch(/^Extracted 4 rows from page "shop\.test\/Keyboard-Mouse/)
    expect(r.state.asked).toBe(1)
  })

  it('SPEED2: the sentence shows origin + path only: never a query, a #fragment or credentials of either address (a page address can carry a token)', async () => {
    const r = rig('https://user:pw@shop.test:8443/Keyboard-Mouse/Category/ID-234?session=SECRET123&cm_sp=redirect#frag-secret')
    noteLanding(r.ctx, 't1', 'https://shop.test/p/pl?N=101702349&token=TOKEN456#top-secret')
    const first = await r.extract()
    expect(first.data.moved).toBe(true)
    expect(first.text).toContain('"https://shop.test:8443/Keyboard-Mouse/Category/ID-234"')
    expect(first.text).toContain('"https://shop.test/p/pl"')
    for (const secret of ['SECRET123', 'TOKEN456', 'frag-secret', 'top-secret', 'cm_sp', 'N=101702349', 'user:pw', 'pw@', '?', '#']) expect(first.text).not.toContain(secret)
  })

  it('the same page (another query, a #fragment, a trailing slash, an upper-case host, another scheme) is the same page: the answer is byte for byte the one without any note', async () => {
    const plain = rig(LISTING)
    const expected = await plain.extract()
    for (const noted of ['https://shop.test/p/pl?N=1', 'https://shop.test/p/pl#top', 'https://shop.test/p/pl/', 'https://SHOP.test/p/pl?x=1', 'http://shop.test/p/pl']) {
      const r = rig(LISTING)
      noteLanding(r.ctx, 't1', noted)
      const got = await r.extract()
      expect(norm(got.text), noted).toBe(norm(expected.text))
      expect(got.data.moved, noted).toBeUndefined()
      expect(r.state.asked, noted).toBe(1)
    }
  })

  it('no note (a tab nobody acted on, a tab of another run, a page that is not http(s)): no check, as before', async () => {
    const a = rig(LANDING)
    expect((await a.extract()).data.moved).toBeUndefined()
    const b = rig(LANDING)
    noteLanding({ host: b.ctx.host, runId: 'other-run' } as ToolContext, 't1', LISTING)
    expect((await b.extract()).data.moved).toBeUndefined()
    const c = rig(LANDING)
    noteLanding(c.ctx, 't1', 'about:blank')
    expect((await c.extract()).data.moved).toBeUndefined()
    const d = rig(LANDING)
    noteLanding(d.ctx, 't2', LISTING) // another tab
    expect((await d.extract()).data.moved).toBeUndefined()
  })

  it('a check that passes is not repeated stale: the tab moved on its own by a later step (noted again) is never refused', async () => {
    const r = rig(LISTING)
    noteLanding(r.ctx, 't1', LISTING)
    expect((await r.extract()).text).toMatch(/^Extracted 4 rows/)
    r.state.url = 'https://shop.test/p/pl/page-2' // the next step (a click that opened page 2) ended here
    noteLanding(r.ctx, 't1', 'https://shop.test/p/pl/page-2?x=1')
    expect((await r.extract({ key: 'offer2' })).text).toMatch(/^Extracted 4 rows/)
  })
})

describe('the steps that end on a page note where the tab is (SPEED1)', () => {
  const hosts: Array<ReturnType<typeof makeHost>> = []
  afterEach(() => {
    for (const h of hosts.splice(0)) disposePageSessions(h)
  })
  const tool = (name: string) => createBrowserTools().find((t) => t.name === name)!

  it('act: the address the frame tree reports after the step is the noted landing (a scroll is enough: every act ends in the same settle)', async () => {
    const transport = new FakeTransport(
      pageResponder((method) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId: 'L1', url: 'https://shop.test/p/pl?N=1' } } }
        if (method === 'Page.getLayoutMetrics') return { layoutViewport: { clientWidth: 800, clientHeight: 600 }, cssLayoutViewport: { clientWidth: 800, clientHeight: 600 }, visualViewport: { clientWidth: 800, clientHeight: 600 } }
        return undefined
      }),
    )
    const host = makeHost({ tabs: [tab('t1', { url: 'https://shop.test/p/pl?N=1' })], acquire: () => transport })
    hosts.push(host)
    const ctx = makeCtx(host, ['t1'])
    expect(landingOf(ctx, 't1')).toBeUndefined()
    const act = tool('act')
    const args = act.inputSchema.parse({ tab: 't1', kind: 'scroll', direction: 'down' })
    const r = await act.run(ctx, args, await act.facts(ctx, args))
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(landingOf(ctx, 't1')).toBe('https://shop.test/p/pl?N=1')
  })

  it('navigate: the address it reports is the noted landing', async () => {
    const transport = new FakeTransport(
      pageResponder((method) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId: 'L1', url: 'https://shop.test/p/pl?N=2' } } }
        return undefined
      }),
    )
    const host = makeHost({ tabs: [tab('t1', { url: 'https://shop.test/p/pl?N=2' })], acquire: () => transport })
    hosts.push(host)
    const ctx = makeCtx(host, ['t1'])
    const nav = tool('navigate')
    const args = nav.inputSchema.parse({ tab: 't1', action: 'reload' })
    const r = await nav.run(ctx, args, await nav.facts(ctx, args))
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(landingOf(ctx, 't1')).toBe((r as { data: { url: string } }).data.url)
    expect(landingOf(ctx, 't1')).toMatch(/^https:\/\/shop\.test\//)
  })
})
