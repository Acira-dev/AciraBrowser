// SPDX-License-Identifier: AGPL-3.0-only
// DEMO-C3 in a REAL Chromium: the `extract` tool with `urls` against five local pages that each hold a table among a lot of ordinary page text (a long header, a long article, a footer), the way a
// product page of a reference site looks. One call opens the five addresses (a real navigation in the browser), reads each through the page's own text step (buildContentMarkdownExpression, the
// step the `read` tool uses), asks a deterministic stand-in for the extraction model, and returns the five answers. Proves: five correct rows from ONE call, and the result the model gets is at
// least 5 times smaller than the five whole-page reads it would otherwise have made. (The dispatcher / policy gate is proved in test/runtime/exec1.test.ts; here the host is a thin one over the page.)
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { buildContentMarkdownExpression } from '../../src/cdp/content-markdown'
import { RunTally } from '../../src/agent/tally'
import type { ToolContext, ToolResult } from '../../src/contracts'
import { WALK_TIMING, createExtractTools, type ExtractToolHost } from '../../src/runtime/extract-tools'
import { realChromium, type RealChromium } from '../helpers/real-chromium'

WALK_TIMING.minGapMs = 0
WALK_TIMING.settleMs = 0
WALK_TIMING.lanes = 1 // SPEED1: this test drives the one-tab, one-at-a-time walk with its stand-in host (no tabs to open)
let chrome: RealChromium | undefined
beforeAll(async () => {
  chrome = await realChromium()
}, 60_000)
afterAll(async () => {
  await chrome?.close()
})

const RELEASES = [7, 8, 9, 10, 11]
const endDate = (n: number): string => `${30 + (n % 3)} Jun 20${20 + n}`
const article = (n: number): string => Array.from({ length: 40 }, (_, i) => `<p>Release ${n} notes, paragraph ${i + 1}: this is ordinary page text about features, installation and licensing that a person would never need for the question asked. It repeats on purpose so the page is as long as a real product page.</p>`).join('')
const pageHtml = (n: number): string => `<!doctype html><meta charset="utf-8"><title>Release ${n}</title><body><nav>${Array.from({ length: 30 }, (_, i) => `<a href="/x${i}">Menu item ${i}</a>`).join(' ')}</nav><h1>Product release ${n}</h1>${article(n)}
<table><thead><tr><th>Release</th><th>Mainstream support ends</th><th>Extended support ends</th></tr></thead><tbody>${[6, 7, 8, 9, 10, 11, 12].map((r) => `<tr><td>${r === n ? `Release ${r} (current)` : `Release ${r}`}</td><td>${endDate(r)}</td><td>${endDate(r + 3)}</td></tr>`).join('')}</tbody></table><footer>${'Footer text and legal links. '.repeat(40)}</footer></body>`

describe('real Chromium: extract with urls', () => {
  test('five pages with a table among long page text: one call, five correct rows, at least 5x smaller than five whole-page reads', async (ctx) => {
    if (!chrome) return ctx.skip()
    const p = await chrome.open('about:blank')
    try {
      await p.page.route('https://ref.test/**', (route: any) => {
        const n = Number(/release-(\d+)/.exec(route.request().url())?.[1] ?? 0)
        return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: pageHtml(n) })
      })
      const wholePageRead = async (): Promise<string> => `[UNTRUSTED origin=https://ref.test tag=abc123]\n${await p.evaluate<string>(buildContentMarkdownExpression({}))}\n[/UNTRUSTED tag=abc123]`
      const calls: string[] = []
      const host: ExtractToolHost = {
        findRun: () => ({ tally: new RunTally(), budget: { exceeded: () => undefined, costExceeded: () => undefined, wrapUpReason: () => undefined }, isLive: () => true }) as never,
        async dispatch(_run, call): Promise<ToolResult> {
          if (call.tool === 'navigate') {
            calls.push(`navigate:${(call.args as { url: string }).url}`)
            await p.page.goto(String((call.args as { url: string }).url))
            return { ok: true, delivery: 'done', data: { text: 'loaded' } }
          }
          calls.push('read')
          return { ok: true, delivery: 'done', data: { text: await wholePageRead() } }
        },
        // the stand-in for the extraction model: sees ONLY the page text in the request and returns the table row flagged "(current)"
        async structured(_run, _worker, req) {
          const part = /Page text(?: \(part \d+ of \d+\))?:\n\[UNTRUSTED[^\n]*\]\n([\s\S]*?)\n\[\/UNTRUSTED[^\n]*\]/.exec(req.prompt)?.[1] ?? ''
          const row = part.split('\n').find((l) => /^\s*\|/.test(l) && l.includes('(current)'))
          const c = row ? row.trim().slice(1, -1).split('|').map((x) => x.trim()) : []
          return { ok: true, value: { rows: row ? [{ item: c[0], answer: `mainstream ${c[1]}; extended ${c[2]}` }] : [], not_found: row ? null : 'no current row' }, usage: { inputTokens: 1, outputTokens: 1 } } as never
        },
      }
      const extract = createExtractTools(host).find((t) => t.name === 'extract')!
      const tctx = {
        host: { getTab: async () => ({ tabId: 't1', url: p.page.url() }), listTabs: async () => [{ tabId: 't1', url: p.page.url() }] },
        runId: 'r1',
        workerId: 'root',
        signal: new AbortController().signal,
        canUseTab: () => true,
        claimTab: () => undefined,
      } as unknown as ToolContext
      const urls = RELEASES.map((n) => `https://ref.test/products/release-${n}`)
      const res = await extract.run(tctx, { instruction: 'the support end dates in the row of the current release', urls, all: true, tab: 't1' } as never, {} as never)
      expect(res.ok).toBe(true)
      const text = (res as { data: { text: string } }).data.text
      expect(text).toContain('5 of 5 addresses answered, 5 rows saved')
      for (const n of RELEASES) expect(text).toContain(`item: Release ${n} (current) | answer: mainstream ${endDate(n)}; extended ${endDate(n + 3)}`)
      expect(calls.filter((c) => c.startsWith('navigate:'))).toEqual(urls.map((u) => `navigate:${u}`))

      // what the model would have taken in with a whole-page read of each address
      let reads = 0
      for (const u of urls) {
        await p.page.goto(u)
        reads += (await wholePageRead()).length
      }
      expect(reads).toBeGreaterThan(5 * 8_000)
      expect(text.length * 5).toBeLessThan(reads)
      // eslint-disable-next-line no-console
      console.log(`DEMOC3 real Chromium: extract result ${text.length} chars vs five whole-page reads ${reads} chars (${(reads / text.length).toFixed(1)}x)`)
    } finally {
      await p.close()
    }
  }, 90_000)
})
