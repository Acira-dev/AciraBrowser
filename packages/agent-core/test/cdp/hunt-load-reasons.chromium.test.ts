// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (17 Dec 2026, browser area), the team's rulings on two open items, in a REAL Chromium with the shell's load watch:
//   O1: a page that never loaded is reported with its TRUE reason ("kept redirecting", "answered with an error (503)", "sent an empty page", "refused the connection", ...); "did
//       not answer" only when nothing came back. The chat line gets the same reason as a fixed key.
//   O2: a slow site (or any failed load) that left the tab's earlier, working page in place does not lock the tab: the tools keep working on the page it shows. A tab that
//       shows no page of its own afterwards (an error page) stays marked, as before.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import type { ToolContext } from '../../src/contracts'
import { makeCtx } from '../tools/fakes'
import { call } from './hunt-common'
import { huntBrowser, huntServer, page, type HuntBrowser, type HuntHost, type HuntServer } from './hunt-host'

let b: HuntBrowser | undefined
let srv: HuntServer
let closedPort = 0
const hosts: HuntHost[] = []
beforeAll(async () => {
  b = await huntBrowser()
  srv = await huntServer({
    '/home': page('<h1>Home</h1><p>working page</p>', 'Home'),
    '/loop': (_q, res) => { res.writeHead(302, { location: '/loop' }); res.end() },
    '/e503': (_q, res) => { res.writeHead(503); res.end() },
    '/empty': (req) => { req.socket.destroy() },
    '/hang': () => { /* never answers */ },
  })
  const net = await import('node:net')
  closedPort = await new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port
      s.close(() => resolve(p))
    })
  })
}, 60_000)
afterAll(async () => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
  await b?.close()
  await srv?.close()
})

async function home() {
  const host = await b!.host({ armLoad: true })
  hosts.push(host)
  const id = await host.add(srv.url('/home'))
  const notices: Array<{ tpl: string; values?: Record<string, unknown> }> = []
  const ctx = makeCtx(host, [id]) as ToolContext
  ;(ctx as { notice?: ToolContext['notice'] }).notice = (tpl, values) => void notices.push({ tpl, ...(values ? { values } : {}) })
  return { host, id, ctx, notices }
}

const run = (name: string, fn: () => Promise<void>, timeout = 60_000) =>
  test(name, async (c) => {
    if (!b) return c.skip()
    await fn()
  }, timeout)

describe('O1: the true reason a page never loaded', () => {
  run('a redirect loop: "kept redirecting"; the chat line\'s reason is redirect_loop', async () => {
    const { ctx, id, notices } = await home()
    const r = await call(ctx, 'navigate', { tab: id, url: srv.url('/loop') })
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/^127\.0\.0\.1 kept redirecting, so the page never loaded\. \(ERR_TOO_MANY_REDIRECTS\)/)
    expect(notices.find((n) => n.tpl === 'notice.page_never_loaded')?.values).toMatchObject({ reason: 'redirect_loop', error: 'ERR_TOO_MANY_REDIRECTS' })
  })
  run('an error with no page (503): "answered with an error (503)"', async () => {
    const { ctx, id, notices } = await home()
    const r = await call(ctx, 'navigate', { tab: id, url: srv.url('/e503') })
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/^127\.0\.0\.1 answered with an error \(503\) instead of the page/)
    expect(notices.find((n) => n.tpl === 'notice.page_never_loaded')?.values).toMatchObject({ reason: 'error_page', status: 503 })
  })
  run('a connection that closes with nothing sent: "sent an empty page"', async () => {
    const { ctx, id } = await home()
    const r = await call(ctx, 'navigate', { tab: id, url: srv.url('/empty') })
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/sent an empty page/)
  })
  run('nothing listening: "refused the connection" (tabs open)', async () => {
    const { ctx } = await home()
    const r = await call(ctx, 'tabs', { action: 'open', url: `http://127.0.0.1:${closedPort}/` })
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/refused the connection/)
    expect(r.message).not.toMatch(/did not answer/)
  })
  run('a port the browser never opens: said so', async () => {
    const { ctx } = await home()
    const r = await call(ctx, 'tabs', { action: 'open', url: 'http://127.0.0.1:1/' })
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/uses a port the browser never opens/)
  })
})

describe('O2: a failed load never locks a tab that still shows its earlier, working page', () => {
  run('a site that never answers (2 x 12 s): "did not answer"; the tab still shows Home and the tools work on it', async () => {
    const { ctx, id, host } = await home()
    const r = await call(ctx, 'navigate', { tab: id, url: srv.url('/hang') })
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/^127\.0\.0\.1 did not answer\. The page never loaded\./)
    expect(r.message).toMatch(/The tab still shows its earlier page \(.*\/home\) and can be used as it is/)
    expect(String(host.tabs.get(id)!.page.url())).toBe(srv.url('/home'))
    const snap = await call(ctx, 'snapshot', { tab: id })
    expect(snap.ok).toBe(true)
    expect(String(snap.data.text)).toContain('working page')
  }, 90_000)
  run('an error page took the tab\'s place (503 with nothing to show): the tab is marked, as before', async () => {
    const { ctx, id } = await home()
    expect((await call(ctx, 'navigate', { tab: id, url: srv.url('/e503') })).ok).toBe(false)
    const snap = await call(ctx, 'snapshot', { tab: id })
    expect(snap.ok).toBe(false)
    expect(snap.code).toBe('navigation_failed')
    expect(snap.message).toMatch(/answered with an error/)
  })
})
