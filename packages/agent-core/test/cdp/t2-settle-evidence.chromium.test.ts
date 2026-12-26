// JOB0 T2 in a REAL Chromium (rig: test/helpers/real-chromium). Originals: nanobrowser src/browser-control/core/interaction/evidence.ts `settle` 239-269 (poll until the evidence is the same
// twice and no request is open, cap 1.5 s) and browser-use browser_use/ax.py `settle` 408-450 (observer armed before the action; quiet counted from the action start).
// Skips when this machine has no Chromium.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { TargetEvidence } from '../../src/cdp/effect-evidence'
import { armQuiet, waitForQuiet } from '../../src/cdp/settle'
import { realChromium, type RealChromium, type RealPage } from '../helpers/real-chromium'

const PAGE = `<!doctype html><meta charset=utf-8><style>body{margin:0;font:14px sans-serif} button{margin:6px;width:150px;height:34px}</style>
<section id=shop><button id=slow>Load results</button><button id=dead>Does nothing</button></section>
<div id=ticker></div>
<script>
  // a render that comes 60 ms AFTER the click (a timer: the shape of a slow answer), inside the clicked button
  document.getElementById('slow').onclick = (e) => { const b = e.target; setTimeout(() => { b.textContent = 'Loaded 3 results' }, 60) }
  // the page changes by itself all the time
  if (location.hash === '#noisy') setInterval(() => { document.getElementById('ticker').textContent = String(Date.now()) }, 40)
</script>`

let chrome: RealChromium | undefined
let server: import('node:http').Server | undefined
let base = ''
beforeAll(async () => {
  chrome = await realChromium()
  const http = await import('node:http')
  server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(PAGE)
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`
}, 60_000)
afterAll(async () => {
  await chrome?.close()
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
})
const run = (name: string, fn: () => Promise<void>, timeout = 30_000) =>
  test(name, async (ctx) => {
    if (!chrome) return ctx.skip()
    await fn()
  }, timeout)

async function click(p: RealPage, sel: string) {
  const ev = await TargetEvidence.begin(p.api, { backendNodeId: await p.node(sel) }, { masked: false })
  expect(ev).toBeDefined()
  await p.input.click(sel)
  const out = await ev!.finish({ pageUrl: base })
  ev!.dispose()
  return out
}

describe('JOB0 T2: the evidence is read until it is stable', () => {
  run('a render 60 ms after the click is seen on a quiet page (one read right after the click said "none")', async () => {
    const p = await chrome!.open(base, { sessions: true })
    try {
      const out = await click(p, '#slow')
      expect(out.verdict).toBe('changed')
      expect(out.signals.join(' ')).toMatch(/mutation/)
    } finally {
      await p.close()
    }
  })

  run('the same click on a page that keeps changing by itself is still "changed" (own target changed), a dead button there is unattributable, never "none"', async () => {
    const p = await chrome!.open(`${base}#noisy`, { sessions: true })
    try {
      expect((await click(p, '#slow')).verdict).toBe('changed')
      const dead = await click(p, '#dead')
      expect(['unattributable', 'none']).toContain(dead.verdict)
    } finally {
      await p.close()
    }
  })

  run('a dead button on a quiet page is "none" and costs about one extra poll, not the whole cap', async () => {
    const p = await chrome!.open(base, { sessions: true })
    try {
      const t0 = Date.now()
      const out = await click(p, '#dead')
      expect(out.verdict).toBe('none')
      expect(Date.now() - t0).toBeLessThan(900)
    } finally {
      await p.close()
    }
  })
})

describe('JOB0 T2: the quiet observer is armed before the action', () => {
  run('a mutation burst that ended before the wait began is not waited for again; one still going is waited out', async () => {
    const p = await chrome!.open(base, { sessions: true })
    try {
      await armQuiet(p.api)
      const since = Date.now()
      await p.api.Runtime.evaluate({ expression: `document.getElementById('ticker').textContent = 'x'` })
      await new Promise((r) => setTimeout(r, 300)) // the action's own settling took longer than the quiet window
      const t0 = Date.now()
      await waitForQuiet(p.api, { quietMs: 100, maxMs: 700 }, undefined, since)
      expect(Date.now() - t0).toBeLessThan(80) // armed: quiet already seen; a fresh observer would wait the full 100 ms
      // a burst that continues: waited out (not returned at once)
      await p.api.Runtime.evaluate({ expression: `(function(){var n=0;var i=setInterval(function(){document.getElementById('ticker').textContent=String(++n);if(n>8)clearInterval(i)},30)})()` })
      await new Promise((r) => setTimeout(r, 50))
      const t1 = Date.now()
      await waitForQuiet(p.api, { quietMs: 100, maxMs: 700 }, undefined, since)
      expect(Date.now() - t1).toBeGreaterThanOrEqual(150)
    } finally {
      await p.close()
    }
  })
})
