// EXEC5a item 3 in a REAL Chromium: the loading-indicator and animation wait that is part of the settle path (Skyvern page.py loading probe, domUtils isAnimationFinished).
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { waitForLoadingDone } from '../../src/cdp/settle'
import { readWhenRendered } from '../../src/tools/ready-read'
import { realChromium, type RealChromium } from '../helpers/real-chromium'

let chrome: RealChromium | undefined
beforeAll(async () => {
  chrome = await realChromium()
}, 60_000)
afterAll(async () => {
  await chrome?.close()
})
const run = (name: string, fn: () => Promise<void>, timeout = 30_000) =>
  test(name, async (ctx) => {
    if (!chrome) return ctx.skip()
    await fn()
  }, timeout)
const enc = (html: string): string => `data:text/html,${encodeURIComponent(html)}`

describe('EXEC5a 3: loading indicators and animations', () => {
  run('a spinner that goes after ~600 ms is waited for; the wait ends when it is gone (not busy)', async () => {
    const p = await chrome!.open(enc(`<div class="spinner" style="width:20px;height:20px;background:#888">...</div><script>setTimeout(function(){document.querySelector('.spinner').remove()},600)</script>`))
    const w = await waitForLoadingDone(p.api, 3_000)
    expect(w.busy).toBe(false)
    expect(w.waitedMs).toBeGreaterThanOrEqual(400)
    expect(w.waitedMs).toBeLessThan(2_000)
    await p.close()
  })
  run('a skeleton that never goes: the wait stops at the cap, says busy, and the SAME indicator costs nothing the next time (a permanent decoration)', async () => {
    const p = await chrome!.open(enc(`<div class="skeleton-block" style="width:200px;height:20px;background:#ddd"></div>`))
    const first = await waitForLoadingDone(p.api, 500)
    expect(first.busy).toBe(true)
    expect(first.waitedMs).toBeGreaterThanOrEqual(450)
    const second = await waitForLoadingDone(p.api, 500)
    expect(second.busy).toBe(false)
    expect(second.waitedMs).toBeLessThan(250)
    await p.close()
  })
  run('aria-busy regions and progress bars count; a plain page does not wait at all', async () => {
    const busy = await chrome!.open(enc(`<section aria-busy="true" style="width:50px;height:20px">x</section>`))
    expect((await waitForLoadingDone(busy.api, 300)).busy).toBe(true)
    await busy.close()
    const plain = await chrome!.open(enc('<p>hello</p><a class="spinner-link" href="#">static link whose class says spinner</a>'))
    const w = await waitForLoadingDone(plain.api, 1_000)
    expect(w.busy).toBe(false)
    expect(w.waitedMs).toBeLessThan(250) // an inert anchor is not a spinner (Skyvern isInertAnchorSpinner)
    await plain.close()
  })
  run('a finite animation (a 700 ms fade) is waited for; an endless one on an ordinary element is not', async () => {
    const fade = await chrome!.open(enc(`<style>@keyframes f{from{opacity:.2}to{opacity:1}} #a{animation:f .7s 1}</style><div id=a>fade</div>`))
    const w = await waitForLoadingDone(fade.api, 3_000)
    expect(w.busy).toBe(false)
    expect(w.waitedMs).toBeGreaterThanOrEqual(300)
    await fade.close()
    const loop = await chrome!.open(enc(`<style>@keyframes r{to{transform:rotate(360deg)}} #a{animation:r 1s infinite;width:20px;height:20px;background:#444}</style><div id=a>logo</div>`))
    const l = await waitForLoadingDone(loop.api, 1_500)
    expect(l.busy).toBe(false)
    expect(l.waitedMs).toBeLessThan(250)
    await loop.close()
  })
  run('a snapshot read waits for the spinner and reports busy when it did not go', async () => {
    const p = await chrome!.open(enc(`<div class="loader" style="width:30px;height:30px;background:#999"></div><p>content</p><script>setTimeout(function(){document.querySelector('.loader').remove()},500)</script>`))
    const seen: boolean[] = []
    const fakePage = { api: p.api, anyFrameLoading: false, retryRead: async <T,>(r: () => Promise<T>) => r() } as never
    const t0 = Date.now()
    await readWhenRendered(fakePage, async () => ({ text: 'x' }), { expectContent: true, onBusy: (b) => seen.push(b) })
    expect(seen).toEqual([false])
    expect(Date.now() - t0).toBeGreaterThanOrEqual(350)
    await p.close()
  })
})
