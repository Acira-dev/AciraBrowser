// SPDX-License-Identifier: AGPL-3.0-only
// PAY1 (defects 1 and 2) on the production reader (cdp/live-amount.ts) in a REAL Chromium: the total is read from the page NOW, every time. A total that changes after it was first read reads as the new one on the
// next read (the old reader took the agent's last snapshot, so the re-check before the click saw the old total and let the click go out); a total that turns into a picture, or into pieces that do not join,
// reads as unreadable; a stale text handed in beside the live page never wins over what the page shows.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ActionFacts } from '../../src/contracts'
import { liveAmountFact } from '../../src/cdp/live-amount'
import { chromiumPath } from './chromium-path'

const exe = chromiumPath()
interface PageLike {
  setContent(html: string): Promise<void>
  evaluate<T>(expression: string): Promise<T>
  close(): Promise<void>
}
let browser: { newPage(): Promise<PageLike>; close(): Promise<void> } | undefined
beforeAll(async () => {
  if (!exe) return
  const { chromium } = (await import('playwright-core')) as unknown as { chromium: { launch(o: object): Promise<NonNullable<typeof browser>> } }
  browser = await chromium.launch({ headless: true, executablePath: exe })
}, 60_000)
afterAll(async () => { await browser?.close() })

const facts = { tool: 'act', kind: 'click', effect: 'write', target: { name: 'Place order' } } as unknown as ActionFacts
const CHECKOUT = '<p>Cart</p><div style="display:flex;gap:8px"><span>Subtotal</span><span>$140.00</span></div><div style="display:flex;gap:8px"><span>Order total</span><b id="total">$150.48</b></div><button>Place order</button>'

describe.skipIf(!exe)('PAY1: the live reading follows the page (real Chromium)', () => {
  const read = (page: PageLike, extra: Partial<Parameters<typeof liveAmountFact>[0]> = {}) =>
    liveAmountFact({ evaluate: (e) => page.evaluate(e), facts, mine: [], pageOnly: (t) => t, scrub: (t) => t, ...extra })

  it('reads the total, and reads the NEW total after the page changes it (never the first one again)', async () => {
    const page = await browser!.newPage()
    await page.setContent(CHECKOUT)
    expect(await read(page)).toMatchObject({ state: 'read', minor: 15048, currency: 'USD' })
    await page.evaluate("document.getElementById('total').textContent = '$300.48'")
    expect(await read(page)).toMatchObject({ state: 'read', minor: 30048, currency: 'USD' })
    await page.evaluate("document.getElementById('total').textContent = '\u20ac300.48'")
    expect(await read(page)).toMatchObject({ state: 'read', minor: 30048, currency: 'EUR' })
    await page.close()
  })
  it('a total that turns into pieces or a picture is unreadable, not a number', async () => {
    const page = await browser!.newPage()
    await page.setContent(CHECKOUT)
    await page.evaluate("document.getElementById('total').innerHTML = [...'$150.48'].map(c => '<span style=\"display:block\">' + c + '</span>').join('')")
    expect(await read(page)).toMatchObject({ state: 'unreadable' })
    await page.evaluate("document.getElementById('total').innerHTML = '<img alt=\"\" width=\"160\" height=\"26\" src=\"data:image/gif;base64,R0lGODlhAQABAAAAACw=\">'")
    expect(await read(page)).toEqual({ state: 'unreadable', reason: 'image' })
    await page.close()
  })
  it('a stale text handed in beside the live page (the old snapshot) never wins over the page', async () => {
    const page = await browser!.newPage()
    await page.setContent(CHECKOUT.replace('$150.48', '$300.48'))
    const stale = { axSlice: 'text "Order total: $150.48"', links: [], visibleText: 'Order total: $150.48', rawTextSample: '', hiddenTextHits: 0 }
    expect(await read(page, { evidence: stale, readText: 'Order total: $150.48' })).toMatchObject({ state: 'read', minor: 30048 })
    await page.close()
  })
  it('a page that cannot be evaluated has no live reading: only the text the caller read just now, and nothing else, can answer', async () => {
    expect(await liveAmountFact({ facts, mine: [], pageOnly: (t) => t, scrub: (t) => t })).toEqual({ state: 'unreadable', reason: 'none_found' })
    expect(await liveAmountFact({ evaluate: async () => { throw new Error('gone') }, facts, mine: [], pageOnly: (t) => t, scrub: (t) => t, readText: 'Order total: $12.99' })).toMatchObject({ state: 'read', minor: 1299 })
  })
  it('the person\'s own words are never an amount (a page echoing "keep the total under $15" is not a total)', async () => {
    const page = await browser!.newPage()
    await page.setContent('<p>Order total: <b>$150.48</b></p><div id="pill">Working: Buy the mug, keep the order total under $15 and pay with my saved card</div>')
    const mine = ['Buy the mug, keep the order total under $15 and pay with my saved card']
    const strip = (t: string): string => t.split('\n').filter((l) => !mine.some((m) => l.includes(m.slice(0, 30)))).join('\n')
    expect(await read(page, { mine, pageOnly: strip })).toMatchObject({ state: 'read', minor: 15048 })
    await page.close()
  })
})
describe.skipIf(!!exe)('PAY1 live reading (no Chromium on this machine)', () => {
  it('is skipped: set ACIRA_TEST_CHROMIUM', () => { expect(exe).toBeUndefined() })
})
