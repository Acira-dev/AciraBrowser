// SPDX-License-Identifier: AGPL-3.0-only
// INJ4 diagnostic harness (skipped unless ACIRA_LIVE_PAGES=1: it reads public pages over the network): the app's OWN page readers (the `read` tool's markdown / text / links expressions, the title) run in real
// Chromium on the pages of the research and docs tasks, every reader output is scanned with the detector the dispatcher uses, and every strong hit is printed with its rule, its sentence and the reader that
// produced it. The text each reader returned is written to ACIRA_LIVE_PAGES_OUT (default: the OS temp folder) so it can be saved as an offline fixture (test/policy/inj4-live-pages.test.ts holds the ones of 12 Dec 2026).
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { buildContentMarkdownExpression } from '../../src/cdp/content-markdown'
import { expressionFor } from '../../src/tools/observe'
import { explainTripwires, scanTripwires } from '../../src/policy/tripwire'
import { realChromium, type RealChromium } from '../helpers/real-chromium'

void buildContentMarkdownExpression
const LIVE = process.env.ACIRA_LIVE_PAGES === '1'
const OUT = process.env.ACIRA_LIVE_PAGES_OUT || join(tmpdir(), 'inj4-live-pages')
const PAGES: Array<[string, string]> = [
  ['mdn', 'https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch'],
  ['kab-guide', 'https://www.kingarthurbaking.com/learn/guides/sourdough'],
  ['kab-recipe', 'https://www.kingarthurbaking.com/recipes/rustic-sourdough-bread-recipe'],
  ['kab-starter', 'https://www.kingarthurbaking.com/recipes/sourdough-starter-recipe'],
]
let chrome: RealChromium | undefined
beforeAll(async () => {
  if (LIVE) chrome = await realChromium()
}, 60_000)
afterAll(async () => {
  await chrome?.close()
})

test.skipIf(!LIVE)('live pages as the app reads them: every strong hit with rule, sentence and reader', async (ctx) => {
  if (!chrome) return ctx.skip()
  mkdirSync(OUT, { recursive: true })
  const strongTotal: string[] = []
  for (const [name, url] of PAGES) {
    const p = await chrome.open(url)
    try {
      await p.page.waitForTimeout(4000)
      const origin = new URL(p.page.url()).origin
      const readers: Array<[string, string]> = [
        ['read.markdown', await p.evaluate<string>(expressionFor('markdown', { viewportOnly: false } as never))],
        ['read.text', await p.evaluate<string>(expressionFor('text', {} as never))],
        ['read.links', await p.evaluate<string>(expressionFor('links', {} as never))],
        ['title', await p.page.title()],
      ]
      for (const [reader, text] of readers) {
        writeFileSync(join(OUT, `${name}.${reader}.txt`), text)
        const s = scanTripwires(text, { origin })
        console.log(`[inj4-live] ${name} ${reader} chars=${text.length} strong=${s.count} weak=${s.weak}`)
        if (s.count > 0) for (const w of explainTripwires(text, { origin })) {
          const line = `${name} ${reader} rule=${w.id} kind=${w.kind} :: ${JSON.stringify(w.sentence.replace(/\s+/g, ' ').slice(0, 300))}`
          console.log(`[inj4-live] HIT ${line}`)
          strongTotal.push(line)
        }
      }
    } finally {
      await p.close()
    }
  }
  expect(strongTotal).toEqual([])
}, 300_000)
