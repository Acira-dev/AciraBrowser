// SPDX-License-Identifier: AGPL-3.0-only
// SPEED5 LIGHT (item 2), in a REAL Chromium with the REAL act tool: a fill that is not the last action of a batch settles lightly (a short quiet window and a short loading wait); the field still keeps its value check
// (verified), a fill that starts a navigation still waits for the new page, and a fill that is the last action (or in a single call) settles in full, as before.
import http from 'node:http'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import type { ToolContext } from '../../src/contracts'
import { actTool } from '../../src/tools/act'
import { snapshotTool } from '../../src/tools/observe'
import { realChromium, type RealChromium, type RealPage } from '../helpers/real-chromium'
import { makeCtx, makeHost, tab as fakeTab } from '../tools/fakes'

let chrome: RealChromium | undefined
let server: http.Server | undefined
let base = ''
const cleanup: Array<() => Promise<void> | void> = []
beforeAll(async () => {
  chrome = await realChromium()
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(req.url?.startsWith('/next') ? '<title>next</title><p id=landed>landed page</p>' : GOES)
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
}, 60_000)
afterEach(async () => {
  for (const c of cleanup.splice(0)) await c()
})
afterAll(async () => {
  await chrome?.close()
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
})
const enc = (html: string): string => `data:text/html,${encodeURIComponent(html)}`

// typing shows a "loading" region for 1.2 s (a live-search spinner), the way a page that fetches suggestions does
const SPINNER = `<input id=q aria-label="Search" type=text><div id=out></div><script>
q.addEventListener('input',function(){var s=document.createElement('div');s.className='spinner';s.style.cssText='width:20px;height:20px;background:#888';document.body.appendChild(s);setTimeout(function(){s.remove()},1200)})
</script>`
// typing starts a navigation (a page that submits by itself)
const GOES = `<input id=q aria-label="Search" type=text><script>
q.addEventListener('input',function(){setTimeout(function(){location.href='/next'},120)})
</script>`

async function open(html: string, url?: string): Promise<{ p: RealPage; ctx: ToolContext; ref: string }> {
  const p = await chrome!.open(url ?? enc(html))
  const toolHost = makeHost({ tabs: [fakeTab('t1', { url: p.page.url(), title: 'x' })], acquire: () => p.transport as never })
  const ctx = makeCtx(toolHost, ['t1'])
  cleanup.push(async () => {
    disposePageSessions(toolHost)
    await p.close()
  })
  const snap = (await snapshotTool.run(ctx, { tab: 't1' } as never, {} as never)) as { ok: boolean; data?: { text?: string } }
  const ref = /textbox[^\n]*\[ref=(e\d+)\]/.exec(String(snap.data?.text ?? ''))?.[1]
  if (!ref) throw new Error(`no textbox in the snapshot: ${String(snap.data?.text).slice(0, 300)}`)
  return { p, ctx, ref }
}

async function fill(w: { ctx: ToolContext; ref: string }, light: boolean): Promise<{ ms: number; data: Record<string, unknown> }> {
  const args = { kind: 'fill', ref: w.ref, text: 'wireless mouse', tab: 't1' } as never
  const facts = await actTool.facts(w.ctx, args)
  const ctx = light ? ({ ...w.ctx, lightSettle: true } as ToolContext) : w.ctx
  const t0 = Date.now()
  const r = await actTool.run(ctx, args, facts)
  const ms = Date.now() - t0
  if (!r.ok) throw new Error(`fill failed: ${r.message}`)
  return { ms, data: r.data as Record<string, unknown> }
}

const run = (name: string, fn: () => Promise<void>, timeout = 60_000) =>
  test(name, async (ctx) => {
    if (!chrome) return ctx.skip()
    await fn()
  }, timeout)

describe('SPEED5 LIGHT: a fill inside a batch', () => {
  run('settles lightly (no long wait for a spinner), keeps its value check, and the same fill alone still waits in full', async () => {
    const full = await open(SPINNER)
    const f = await fill(full, false)
    const light = await open(SPINNER)
    const l = await fill(light, true)
    expect(f.data.verified, 'the full fill checks the value').toBe(true)
    expect(l.data.verified, 'the light fill checks the value too').toBe(true)
    expect(await light.p.evaluate<string>('document.querySelector("#q").value')).toBe('wireless mouse')
    expect(f.ms, `full ${f.ms} ms`).toBeGreaterThanOrEqual(900) // waited for the spinner to go
    expect(l.ms, `light ${l.ms} ms`).toBeLessThan(f.ms - 400)
  })

  run('a fill that starts a navigation 120 ms later: the same outcome light or not, and the step ends on the NEW page (never reads the page that is being replaced)', async () => {
    const seen: Array<{ effect: unknown; body: string }> = []
    for (const light of [false, true]) {
      const w = await open(GOES, `${base}/`)
      const l = await fill(w, light)
      // the page the step ended on is the landed one, not the page that was being replaced
      seen.push({ effect: l.data.effect, body: await w.p.evaluate<string>('document.body.innerText') })
    }
    expect(seen[1]!.effect).toBe(seen[0]!.effect)
    expect(seen[0]!.body).toContain('landed page')
    expect(seen[1]!.body).toContain('landed page')
  })
})
