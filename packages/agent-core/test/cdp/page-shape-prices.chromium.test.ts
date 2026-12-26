// ORDER2 (F2, 13 Dec 2026), in a REAL Chromium: the price evidence of the page shape (cdp/page-shape.ts) in every written form a shop uses, in open shadow roots and in same-origin frames; and the structural rule for what cannot
// be read: a cross-origin frame INSIDE the form of the control counts as card evidence (any money taker may sit there), one outside the form does not; a price drawn as an image is unreadable and says nothing.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { normalizePageShape, PAGE_SHAPE_FN } from '../../src/cdp/page-shape'
import { realChromium, serveFixtures, type RealChromium } from '../helpers/real-chromium'

let chrome: RealChromium | undefined
let server: Awaited<ReturnType<typeof serveFixtures>> | undefined
beforeAll(async () => {
  chrome = await realChromium()
  if (chrome) server = await serveFixtures()
}, 60_000)
afterAll(async () => {
  await chrome?.close()
  await server?.close()
})

const CASES: Array<[string, { total: boolean; card: boolean }]> = [
  ['none', { total: false, card: false }],
  ['usd', { total: true, card: false }],
  ['eurAfter', { total: true, card: false }],
  ['zl', { total: true, card: false }],
  ['kr', { total: true, card: false }],
  ['codeBefore', { total: true, card: false }],
  ['codeAfter', { total: true, card: false }],
  ['shadow', { total: true, card: false }],
  ['frame', { total: true, card: false }],
  ['image', { total: false, card: false }],
  ['xframeIn', { total: false, card: true }],
  ['xframeOut', { total: false, card: false }],
]
describe('the page shape reads money in a real Chromium', () => {
  for (const [hash, want] of CASES) {
    test(`${hash} -> total ${want.total}, card ${want.card}`, async (ctx) => {
      if (!chrome || !server) return ctx.skip()
      const p = await chrome.open(`${server.page('order-prices.html')}#${hash}`, { sessions: true })
      try {
        await new Promise((r) => setTimeout(r, 600)) // frames load
        const doc = await p.api.Runtime.evaluate({ expression: `document.getElementById('go')`, returnByValue: false })
        const r = await p.api.Runtime.callFunctionOn({ functionDeclaration: PAGE_SHAPE_FN, objectId: doc.result.objectId as string, returnByValue: true })
        const shape = normalizePageShape(r.result?.value)
        expect(shape?.total, hash).toBe(want.total)
        expect(shape?.card, hash).toBe(want.card)
      } finally {
        await p.close()
      }
    }, 40_000)
  }
})
