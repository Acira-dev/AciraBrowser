// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (17 Dec 2026, browser area): the tab the agent works in is closed or navigated by the PERSON, in a REAL Chromium with the shell's load watch.
//   F10: the person closed the tab while the agent's navigation (or a new tab's first load) was loading: the step said "<site> did not answer. The page never loaded. Do not try
//        this address again", told the person in the chat that the page never loaded, and counted the address as failing (a third open of it was then refused). The site was fine.
// Guards: a ref of a page the person navigated away from is stale (nothing pressed); a closed tab answers plainly; a call with no tab never falls back to another tab.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import type { ToolContext } from '../../src/contracts'
import { makeCtx } from '../tools/fakes'
import { call, refOf, snapshotText } from './hunt-common'
import { huntBrowser, huntServer, page, type HuntBrowser, type HuntHost, type HuntServer } from './hunt-host'

let b: HuntBrowser | undefined
let srv: HuntServer
const hosts: HuntHost[] = []
beforeAll(async () => {
  b = await huntBrowser()
  srv = await huntServer({
    '/home': page('<h1>Home</h1><button onclick="document.body.append(\'pressed\')">Press me</button>', 'Home'),
    '/next': page('<h1>Next</h1>', 'Next'),
    '/slow': (_q, res) => {
      setTimeout(() => {
        try {
          res.writeHead(200, { 'content-type': 'text/html' })
          res.end(page('<h1>Slow</h1>'))
        } catch {
          /* the tab went away */
        }
      }, 4_000)
    },
  })
}, 60_000)
afterAll(async () => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
  await b?.close()
  await srv?.close()
})

async function setup() {
  const host = await b!.host({ armLoad: true })
  hosts.push(host)
  const id = await host.add(srv.url('/home'))
  const notices: string[] = []
  const ctx = makeCtx(host, [id]) as ToolContext & { claims: Map<string, unknown> }
  ;(ctx as { notice?: ToolContext['notice'] }).notice = (tpl) => void notices.push(tpl)
  return { host, id, ctx, notices }
}

const run = (name: string, fn: () => Promise<void>, timeout = 60_000) =>
  test(name, async (c) => {
    if (!b) return c.skip()
    await fn()
  }, timeout)

describe('F10: the person closes the tab while the agent\'s page loads', () => {
  run('navigate: the step says the tab was closed, not that the site did not answer; no chat notice; the address is not counted as failing', async () => {
    const { host, id, ctx, notices } = await setup()
    await snapshotText(ctx, id)
    const pending = call(ctx, 'navigate', { tab: id, url: srv.url('/slow') })
    await new Promise((r) => setTimeout(r, 800))
    await host.personClose(id)
    const r = await pending
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/was closed/)
    expect(r.message).not.toMatch(/did not answer|never loaded|Do not try this address again/)
    expect(notices).not.toContain('notice.page_never_loaded')
    // twice more, each time closed by the person: the address is never refused as one that "did not load twice"
    for (let i = 0; i < 2; i++) {
      const id2 = await host.add(srv.url('/home'))
      ctx.claimTab(id2, 'owned')
      await snapshotText(ctx, id2)
      const p2 = call(ctx, 'navigate', { tab: id2, url: srv.url('/slow') })
      await new Promise((r) => setTimeout(r, 800))
      await host.personClose(id2)
      expect((await p2).message).toMatch(/was closed/)
    }
    const id3 = await host.add(srv.url('/home'))
    ctx.claimTab(id3, 'owned')
    const ok3 = await call(ctx, 'navigate', { tab: id3, url: srv.url('/slow') })
    expect(ok3.ok).toBe(true)
  })

  run('tabs open: the new tab is closed by the person while its page loads: the same plain sentence, nothing counted', async () => {
    const { host, ctx, notices } = await setup()
    const before = new Set((await host.listTabs()).map((t) => t.tabId))
    const pending = call(ctx, 'tabs', { action: 'open', url: srv.url('/slow') })
    let fresh: string | undefined
    for (let i = 0; i < 40 && !fresh; i++) {
      await new Promise((r) => setTimeout(r, 50))
      fresh = (await host.listTabs()).map((t) => t.tabId).find((t) => !before.has(t))
    }
    expect(fresh).toBeDefined()
    await new Promise((r) => setTimeout(r, 800))
    await host.personClose(fresh!)
    const r = await pending
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/was closed/)
    expect(r.message).not.toMatch(/did not answer|never loaded/)
    expect(notices).not.toContain('notice.page_never_loaded')
  })
})

describe('the tab is closed or navigated by the person between steps (guards)', () => {
  run('the person navigated away: a ref of the old page is stale, nothing is pressed', async () => {
    const { host, id, ctx } = await setup()
    const t = await snapshotText(ctx, id)
    await host.tabs.get(id)!.page.goto(srv.url('/next'))
    const r = await call(ctx, 'act', { tab: id, kind: 'click', ref: refOf(t, 'Press me') })
    expect(r.ok).toBe(false)
    expect(r.code).toBe('stale_ref')
    expect(r.delivery).toBe('not_sent')
  })

  run('the person closed the tab: every page tool says the tab is gone, at once; a call with no tab never picks another tab', async () => {
    const { host, id, ctx } = await setup()
    const other = await host.add(srv.url('/next'))
    ctx.claimTab(other, 'owned')
    await snapshotText(ctx, id)
    await host.personClose(id)
    for (const [name, args] of [['snapshot', { tab: id }], ['act', { tab: id, kind: 'click', ref: 'e1' }], ['navigate', { tab: id, url: srv.url('/next') }], ['read', { tab: id }]] as const) {
      const r = await call(ctx, name, args as Record<string, unknown>)
      expect(r.ok).toBe(false)
      expect(r.message).toMatch(/no longer exists/)
      expect(r.ms).toBeLessThan(2_000)
    }
    ;(ctx as { defaultTabId?: () => string }).defaultTabId = () => id
    const r = await call(ctx, 'snapshot', {})
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/no longer open/)
    expect(r.message).toContain(other)
  })
})
