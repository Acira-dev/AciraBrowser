// SPDX-License-Identifier: AGPL-3.0-only
// EXTRACT4 (real run live41, run_e3c3f993b36a4188): the model called `extract` with a selector it guessed (".item-cell"); the page did not use that class, the read answered "(empty)", and `extract`
// said "The page is empty (nothing to extract)" for a page that was FULL. Now: a selector that matches nothing, matches no text, or is not valid CSS makes `extract` read the WHOLE page in the same call
// and say so in one sentence; a selector that matches something is read as before; only a page with no text itself is "empty". A thin host (no dispatcher): what the tool asks the read and what it hands back.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RunTally } from '../../src/agent/tally'
import type { ToolContext, ToolResult } from '../../src/contracts'
import { SELECTOR_INVALID_NOTE, SELECTOR_MISS_NOTE, WALK_TIMING, createExtractTools, type ExtractToolHost } from '../../src/runtime/extract-tools'
import { READ_NO_MATCH_TEXT } from '../../src/tools/common'

const was = { settleMs: WALK_TIMING.settleMs, minGapMs: WALK_TIMING.minGapMs, lanes: WALK_TIMING.lanes, requests: WALK_TIMING.requests, retrySettleMs: WALK_TIMING.retrySettleMs }
beforeEach(() => {
  WALK_TIMING.settleMs = 0
  WALK_TIMING.minGapMs = 0
  WALK_TIMING.retrySettleMs = 0
  WALK_TIMING.lanes = 1
  WALK_TIMING.requests = 3
})
afterEach(() => Object.assign(WALK_TIMING, was))

const EMPTY_MESSAGE = 'The page is empty (nothing to extract). Wait for it to load, or check the address.'
const SCHEMA = [{ name: 'title', type: 'string' }, { name: 'price', type: 'number' }]
const FULL = 'Results\nBOOK|Mouse A|10|4\nBOOK|Mouse B|12|4\nBOOK|Mouse C|8|4\nBOOK|Mouse D|9|3'
const okRead = (text: string, extra: Record<string, unknown> = {}): ToolResult => ({ ok: true, delivery: 'done', data: { text, ...extra } })
const failRead = (code: 'invalid_args' | 'blocked_by_policy' | 'cancelled', message: string): ToolResult => ({ ok: false, delivery: 'not_sent', code, message, retryable: false })
type ReadArgs = { tab?: string; format?: string; selector?: string; offset?: number }

function rig(read: (args: ReadArgs, url: string) => ToolResult | Promise<ToolResult>, startUrl = 'https://shop.test/list') {
  const state = { url: startUrl, reads: [] as ReadArgs[], asked: [] as string[], inflight: 0, maxInflight: 0, latencyMs: 0, abort: new AbortController() }
  const run = { tally: new RunTally(), budget: { exceeded: () => undefined, costExceeded: () => undefined, wrapUpReason: () => undefined }, isLive: () => true }
  const host: ExtractToolHost = {
    findRun: () => run as never,
    async dispatch(_run, call): Promise<ToolResult> {
      if (call.tool === 'navigate') {
        state.url = String((call.args as { url: string }).url)
        return okRead('loaded')
      }
      state.reads.push(call.args as ReadArgs)
      const got = await read(call.args as ReadArgs, state.url)
      // the dispatcher hands a read's text to the model inside the untrusted envelope: so does this host
      if (got.ok && typeof (got.data as { text?: unknown }).text === 'string' && !(got.data as { text: string }).text.startsWith('[UNTRUSTED')) {
        const d = got.data as { text: string }
        return { ...got, data: { ...d, text: `[UNTRUSTED origin=https://shop.test tag=ab12]\n${d.text}\n[/UNTRUSTED tag=ab12]` } }
      }
      return got
    },
    async structured(_run, _worker, req) {
      state.asked.push(req.prompt)
      state.inflight++
      state.maxInflight = Math.max(state.maxInflight, state.inflight)
      try {
        if (state.latencyMs) await new Promise((r) => setTimeout(r, state.latencyMs))
      } finally {
        state.inflight--
      }
      const rows = [...req.prompt.matchAll(/BOOK\|([^|\n]+)\|([\d.]+)\|(\d)/g)].map((m) => ({ title: m[1], price: Number(m[2]) }))
      return { ok: true, value: { rows, not_found: rows.length === 0 ? 'no books' : null }, usage: { inputTokens: 1, outputTokens: 1 } } as never
    },
  }
  const tools = createExtractTools(host)
  const ctx = {
    host: { getTab: async () => ({ tabId: 't1', url: state.url }), listTabs: async () => [{ tabId: 't1', url: state.url }] },
    runId: 'r1',
    workerId: 'root',
    signal: state.abort.signal,
    canUseTab: () => true,
    claimTab: () => undefined,
  } as unknown as ToolContext
  const call = async (name: 'extract' | 'collect_pages', args: Record<string, unknown>): Promise<{ ok: boolean; code?: string; text: string }> => {
    const tool = tools.find((t) => t.name === name)!
    const parsed = tool.inputSchema.parse({ tab: 't1', ...args })
    const res = (await tool.run(ctx, parsed as never, {} as never)) as ToolResult
    return { ok: res.ok, ...(res.ok ? {} : { code: res.code }), text: res.ok ? String((res.data as { text: string }).text) : res.message }
  }
  return { state, call }
}
const ASK = { instruction: 'the title and price of every book', schema: SCHEMA, key: 'offer' }
const count = (text: string, part: string): number => text.split(part).length - 1

describe('extract: a selector that gives nothing reads the whole page (EXTRACT4)', () => {
  const wholeOr = (selectorAnswer: (args: ReadArgs) => ToolResult) => (a: ReadArgs) => (a.selector ? selectorAnswer(a) : okRead(FULL))

  it('a guessed selector that matches nothing, read answers "(empty)": the whole page is read in the same call, the rows are there, one sentence says so', async () => {
    const t = rig(wholeOr(() => okRead('(empty)')))
    const r = await t.call('extract', { ...ASK, selector: '.item-cell' })
    expect(r.ok).toBe(true)
    expect(r.text).toContain('Extracted 4 rows')
    expect(r.text).not.toContain('The page is empty')
    expect(count(r.text, SELECTOR_MISS_NOTE)).toBe(1)
    expect(t.state.reads.map((a) => a.selector)).toEqual(['.item-cell', undefined]) // the selector read, then the whole page (same read tool, same format)
    expect(t.state.reads[1]).toMatchObject({ tab: 't1', format: 'markdown' })
    expect(t.state.asked).toHaveLength(1)
  })

  it('the real read\'s own answer (its no-match text and flag) is the same', async () => {
    const t = rig(wholeOr(() => okRead(READ_NO_MATCH_TEXT, { noMatch: true })))
    const r = await t.call('extract', { ...ASK, selector: '.item-cell' })
    expect(r.text).toContain('Extracted 4 rows')
    expect(count(r.text, SELECTOR_MISS_NOTE)).toBe(1)
    expect(t.state.asked[0]).not.toContain('Nothing was read') // the extraction is never asked about the no-match text
  })

  it('and when only the text comes back (the flag lost on the way) it is still recognised', async () => {
    const t = rig(wholeOr(() => okRead(`[UNTRUSTED origin=https://shop.test tag=ab12]\n${READ_NO_MATCH_TEXT}\n[/UNTRUSTED tag=ab12]`)))
    const r = await t.call('extract', { ...ASK, selector: '.item-cell' })
    expect(r.text).toContain('Extracted 4 rows')
    expect(count(r.text, SELECTOR_MISS_NOTE)).toBe(1)
  })

  it('several matches that hold no text (only the count line) are the same: the whole page is read', async () => {
    const t = rig(wholeOr(() => okRead('[3 elements match the selector]\n\n')))
    const r = await t.call('extract', { ...ASK, selector: '.cell' })
    expect(r.text).toContain('Extracted 4 rows')
    expect(count(r.text, SELECTOR_MISS_NOTE)).toBe(1)
  })

  it('an invalid selector (the read refuses it) is the same, with its own sentence', async () => {
    const t = rig(wholeOr(() => failRead('invalid_args', "read: SyntaxError: Failed to execute 'querySelector': '[[' is not a valid selector.")))
    const r = await t.call('extract', { ...ASK, selector: '[[' })
    expect(r.ok).toBe(true)
    expect(r.text).toContain('Extracted 4 rows')
    expect(count(r.text, SELECTOR_INVALID_NOTE)).toBe(1)
    expect(r.text).not.toContain(SELECTOR_MISS_NOTE)
  })

  it('a selector that matches the right area reads only that area: no second read, no sentence', async () => {
    const t = rig(wholeOr(() => okRead('BOOK|Mouse B|12|4\nBOOK|Mouse C|8|4')))
    const r = await t.call('extract', { ...ASK, selector: '.results' })
    expect(r.text).toContain('Extracted 2 rows')
    expect(r.text).not.toContain(SELECTOR_MISS_NOTE)
    expect(r.text).not.toContain('whole page')
    expect(t.state.reads).toHaveLength(1)
    expect(t.state.asked[0]).not.toContain('Mouse A')
  })

  it('a few characters that the selector did match are the answer (a price is short), not "empty" and not a reason to read the page', async () => {
    const t = rig(wholeOr(() => okRead('BOOK|A|5|1')))
    const r = await t.call('extract', { ...ASK, selector: '.price' })
    expect(r.text).toContain('Extracted 1 row')
    expect(r.text).not.toContain('The page is empty')
    expect(r.text).not.toContain(SELECTOR_MISS_NOTE)
    expect(t.state.reads).toHaveLength(1)
  })

  it('a page with no text itself is still empty, with today\'s message and no sentence about a selector (with or without a selector)', async () => {
    const withSel = rig(() => okRead('(empty)'))
    const a = await withSel.call('extract', { ...ASK, selector: '.item-cell' })
    expect(a.ok).toBe(true)
    expect(a.text).toBe(EMPTY_MESSAGE)
    expect(withSel.state.reads).toHaveLength(2) // the selector, then the whole page: that was empty too
    expect(withSel.state.asked).toHaveLength(0)
    const noSel = rig(() => okRead('(empty)'))
    const b = await noSel.call('extract', { ...ASK })
    expect(b.text).toBe(EMPTY_MESSAGE)
    expect(noSel.state.reads).toHaveLength(1)
    const tiny = rig(() => okRead('Loading'))
    expect((await tiny.call('extract', { ...ASK })).text).toBe(EMPTY_MESSAGE)
  })

  it('an invalid selector on a page that is itself empty: the empty message', async () => {
    const t = rig((a) => (a.selector ? failRead('invalid_args', 'read: SyntaxError') : okRead('(empty)')))
    expect((await t.call('extract', { ...ASK, selector: '[[' })).text).toBe(EMPTY_MESSAGE)
  })

  it('a read that fails for another reason (a block by the gate) is not retried: its error is what the model gets, as before', async () => {
    const t = rig(() => failRead('blocked_by_policy', 'The organisation blocks this site.'))
    const r = await t.call('extract', { ...ASK, selector: '.item-cell' })
    expect(r.ok).toBe(false)
    expect(r.code).toBe('blocked_by_policy')
    expect(t.state.reads).toHaveLength(1)
  })

  it('a page the selector did not help with, but that cannot be read whole, gives that read\'s own reason (not a selector message)', async () => {
    const t = rig((a) => (a.selector ? okRead('(empty)') : failRead('blocked_by_policy', 'The organisation blocks this site.')))
    const r = await t.call('extract', { ...ASK, selector: '.item-cell' })
    expect(r.ok).toBe(false)
    expect(r.code).toBe('blocked_by_policy')
  })

  it('Stop between the two reads: the whole page is not read, the call ends as cancelled', async () => {
    const t = rig((a) => {
      if (a.selector) t.state.abort.abort()
      return a.selector ? okRead('(empty)') : okRead(FULL)
    })
    const r = await t.call('extract', { ...ASK, selector: '.item-cell' })
    expect(r.ok).toBe(false)
    expect(r.code).toBe('cancelled')
    expect(t.state.reads).toHaveLength(1)
    expect(t.state.asked).toHaveLength(0)
  })

  it('the page text stays page data and the 3-request cap holds on a long page read whole after a wrong selector', async () => {
    const lines = Array.from({ length: 600 }, (_, i) => `BOOK|Title number ${i + 1} ${'x'.repeat(40)}|${i + 1}|3`)
    const t = rig((a) => (a.selector ? okRead('(empty)') : okRead(`Results\n${lines.join('\n')}`)))
    t.state.latencyMs = 15
    const r = await t.call('extract', { ...ASK, selector: '.item-cell' })
    expect(r.text).toContain('Extracted 600 rows')
    expect(count(r.text, SELECTOR_MISS_NOTE)).toBe(1)
    expect(t.state.maxInflight).toBeGreaterThanOrEqual(2)
    expect(t.state.maxInflight).toBeLessThanOrEqual(3)
    expect(t.state.asked.every((p) => /\[UNTRUSTED/.test(p))).toBe(true) // the page text always goes to the extraction inside the untrusted envelope
  })

  it('the selector help tells the model to leave a guessed selector out', async () => {
    const tools = createExtractTools({} as ExtractToolHost)
    for (const tool of tools) {
      const help = String((tool.inputSchema as unknown as { shape: { selector: { description?: string } } }).shape.selector.description)
      expect(help).toMatch(/SAW this selector in a read of this page/)
    }
    expect(tools.find((t) => t.name === 'extract')!.description).toMatch(/Leave selector out unless you SAW it in a read of this page/)
  })
})

describe('extract with urls and collect_pages: the same, once per page (EXTRACT4)', () => {
  const book = (n: number): string => `Results page ${n}\nBOOK|Mouse ${n}A|${10 + n}|4\nBOOK|Mouse ${n}B|${20 + n}|4`
  const pageOf = (url: string): number => Number(/page-(\d+)\.html/.exec(url)?.[1] ?? 0)

  it('urls: a wrong selector on every address reads each page whole; the result says so once, naming the pages', async () => {
    const t = rig((a, url) => (a.selector ? okRead('(empty)') : okRead(book(pageOf(url)))))
    const urls = [1, 2, 3].map((n) => `https://shop.test/page-${n}.html`)
    const r = await t.call('extract', { ...ASK, urls, all: true, selector: '.item-cell' })
    expect(r.text).toContain('3 of 3 addresses answered, 6 rows saved')
    expect(count(r.text, SELECTOR_MISS_NOTE)).toBe(1)
    expect(r.text).toMatch(/Pages: .*page-1\.html.*page-2\.html.*page-3\.html/)
    expect(r.text).not.toContain('the page is empty')
  })

  it('urls: a right selector on one address and a wrong one on the others: only the others are named', async () => {
    const t = rig((a, url) => (a.selector ? (pageOf(url) === 2 ? okRead(`BOOK|Mouse 2A|12|4`) : okRead('[2 elements match the selector]\n\n')) : okRead(book(pageOf(url)))))
    const urls = [1, 2, 3].map((n) => `https://shop.test/page-${n}.html`)
    const r = await t.call('extract', { ...ASK, urls, all: true, selector: '.item-cell' })
    expect(r.text).toContain('3 of 3 addresses answered, 5 rows saved') // page 2 gave its one selected row
    expect(count(r.text, SELECTOR_MISS_NOTE)).toBe(1)
    expect(r.text).toContain('page-1.html')
    expect(r.text).toMatch(/Pages: [^\n]*page-1\.html[^\n]*page-3\.html/)
    expect(r.text).not.toMatch(/Pages: [^\n]*page-2\.html/)
  })

  it('urls without a selector, and a single address: no sentence about a selector at all', async () => {
    const t = rig((_a, url) => okRead(book(pageOf(url))))
    const urls = [1, 2].map((n) => `https://shop.test/page-${n}.html`)
    const r = await t.call('extract', { ...ASK, urls, all: true })
    expect(r.text).not.toContain('selector')
    const one = rig((a, url) => (a.selector ? okRead('(empty)') : okRead(book(pageOf(url)))))
    const s = await one.call('extract', { ...ASK, urls: ['https://shop.test/page-1.html'], all: true, selector: '.x' })
    expect(s.text).toContain(SELECTOR_MISS_NOTE) // one address: the sentence alone
    expect(s.text).not.toContain('Pages:')
  })

  it('urls: a page that is itself empty is still skipped as "the page is empty"; a page that only the selector missed is not', async () => {
    const t = rig((a, url) => (pageOf(url) === 2 ? okRead('(empty)') : a.selector ? okRead('(empty)') : okRead(book(pageOf(url)))))
    const urls = [1, 2, 3].map((n) => `https://shop.test/page-${n}.html`)
    const r = await t.call('extract', { ...ASK, urls, all: true, selector: '.item-cell' })
    expect(r.text).toContain('2 of 3 addresses answered')
    expect(r.text).toMatch(/NOT answered: [^\n]*page-2\.html: the page is empty/)
  })

  it('collect_pages: a wrong selector reads each page whole and says on which pages', async () => {
    const t = rig((a, url) => (a.selector ? okRead('(empty)') : okRead(book(pageOf(url)))), 'https://shop.test/page-1.html')
    const r = await t.call('collect_pages', { instruction: 'the title and price of every book', schema: SCHEMA, key: 'price', pages: '3', selector: '.item-cell' })
    expect(r.text).toContain('COMPLETE: 3 of 3 pages collected')
    expect(r.text).toContain('6 rows saved')
    expect(r.text).toMatch(/The selector gave nothing on pages 1-3 .*the whole pages were read there/)
  })

  it('collect_pages with a selector that works: no sentence', async () => {
    const t = rig((a, url) => (a.selector ? okRead(`BOOK|Mouse ${pageOf(url)}A|${10 + pageOf(url)}|4`) : okRead(book(pageOf(url)))), 'https://shop.test/page-1.html')
    const r = await t.call('collect_pages', { instruction: 'the title and price of every book', schema: SCHEMA, key: 'price', pages: '3', selector: '.item-cell' })
    expect(r.text).toContain('COMPLETE: 3 of 3 pages collected')
    expect(r.text).toContain('3 rows saved')
    expect(r.text).not.toContain('selector')
  })
})
