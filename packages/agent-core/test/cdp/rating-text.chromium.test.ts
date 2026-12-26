// SPDX-License-Identifier: AGPL-3.0-only
// LONG6, in a REAL Chromium: a rating shown only as an icon (books.toscrape.com: <p class="star-rating Three"> with five empty <i> glyphs; a star widget with an aria-label) has no text, so
// no model reading the page text (the main one, or the engine's extraction request) could tell a one-star book from a five-star one. `read` now writes it as "(star-rating Three)".
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { buildContentMarkdownExpression } from '../../src/cdp/content-markdown'
import { realChromium, type RealChromium } from '../helpers/real-chromium'

let chrome: RealChromium | undefined
beforeAll(async () => {
  chrome = await realChromium()
}, 60_000)
afterAll(async () => {
  await chrome?.close()
})

const HTML = `<!doctype html><meta charset="utf-8"><body>
<ol><li><article><h3><a href="https://x.test/a">A Light in the Attic</a></h3><p class="star-rating Three"><i class="icon-star"></i><i class="icon-star"></i><i class="icon-star"></i><i class="icon-star"></i><i class="icon-star"></i></p><p>£51.77</p></article></li>
<li><article><h3><a href="https://x.test/b">Tipping the Velvet</a></h3><p class="star-rating One"><i class="icon-star"></i><i class="icon-star"></i><i class="icon-star"></i><i class="icon-star"></i><i class="icon-star"></i></p><p>£53.74</p></article></li>
<li><article><h3><a href="https://x.test/c">Third</a></h3><div class="rating" aria-label="Rated 4 out of 5"><span class="icon-star"></span><span class="icon-star"></span></div><p>£9.00</p></article></li>
<li><article><h3><a href="https://x.test/d">Fourth</a></h3><p>No rating here</p><span class="icon-star"></span><p>£1.00</p></article></li></ol></body>`

describe('icon-only ratings in the page text', () => {
  test('read writes the rating class / label of an empty rating element; a plain icon and the rest of the page are unchanged', async (ctx) => {
    if (!chrome) return ctx.skip()
    const p = await chrome.open(`data:text/html;charset=utf-8,${encodeURIComponent(HTML)}`)
    try {
      const md = await p.evaluate<string>(buildContentMarkdownExpression({ viewport: false } as any))
      expect(md).toContain('(star-rating Three)')
      expect(md).toContain('(star-rating One)')
      expect(md).toContain('(Rated 4 out of 5 / rating)')
      expect(md).toContain('£51.77')
      expect(md).not.toMatch(/icon-star/)
      // each book's own rating sits in its own block, in page order
      expect(md.indexOf('A Light in the Attic')).toBeLessThan(md.indexOf('(star-rating Three)'))
      expect(md.indexOf('(star-rating Three)')).toBeLessThan(md.indexOf('Tipping the Velvet'))
    } finally {
      await p.close()
    }
  }, 40_000)
})
