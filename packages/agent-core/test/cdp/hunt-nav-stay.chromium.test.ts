// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (17 Dec 2026, browser area), finding F3: a page that asks "Leave this page?" (beforeunload) once the agent has typed into it. The engine answers that question
// "stay" on its own (cdp/dialogs.ts: the page keeps what it holds), so the navigation never happens. In a REAL Chromium, before the fix:
//   - a same-site address came back as "Navigation to ... failed: net::ERR_ABORTED" (read as a broken site), delivery unknown;
//   - with the shell's load watch (armLoad: what the app has) an address from elsewhere and a reload waited 2 x 12 s and said "<site> did not answer. The page never loaded.",
//     and the tab was then marked as never loaded: every snapshot / act on that working page answered the same false sentence (the tab was stuck for the rest of the run).
// Now the step ends at once with the plain reason (the page asked to keep what it holds; Acira stayed; nothing was opened; nothing was sent), and the tab stays usable.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import { makeCtx } from '../tools/fakes'
import { call, refOf, snapshotText } from './hunt-common'
import { huntBrowser, huntServer, page, type HuntBrowser, type HuntHost, type HuntServer } from './hunt-host'

let b: HuntBrowser | undefined
let srv: HuntServer
const hosts: HuntHost[] = []
beforeAll(async () => {
  b = await huntBrowser()
  srv = await huntServer({
    '/form': page(`<h1>Draft</h1><input aria-label="Draft" oninput="window.onbeforeunload=function(e){e.preventDefault();e.returnValue='unsaved'}"><a href="/next">Same site link</a><a href="/second">Second</a>`, 'Form'),
    '/plain': page(`<h1>Plain</h1><input aria-label="Draft" oninput="window.onbeforeunload=function(e){e.preventDefault();e.returnValue='unsaved'}">`, 'Plain'),
    '/second': page('<h1>Second</h1>', 'Second'),
    '/next': page('<h1>Next</h1><p>arrived</p>', 'Next'),
  })
}, 60_000)
afterAll(async () => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
  await b?.close()
  await srv?.close()
})

const STAYED = /asked whether to leave it/i

async function formTab(armLoad: boolean, path = '/form') {
  const host = await b!.host({ armLoad })
  hosts.push(host)
  const id = await host.add(srv.url(path))
  const ctx = makeCtx(host, [id])
  const t = await snapshotText(ctx, id)
  const typed = await call(ctx, 'act', { tab: id, kind: 'type', ref: refOf(t, 'Draft'), text: 'unsaved words' })
  expect(typed.ok).toBe(true)
  return { host, id, ctx, url: () => String(host.tabs.get(id)!.page.url()) }
}

const run = (name: string, fn: () => Promise<void>, timeout = 60_000) =>
  test(name, async (c) => {
    if (!b) return c.skip()
    await fn()
  }, timeout)

describe('F3: navigating away from a page that asks to stay', () => {
  for (const armLoad of [false, true]) {
    const where = armLoad ? 'with the shell load watch' : 'without a load watch'
    run(`same-site address (${where}): the plain reason at once, not net::ERR_ABORTED; nothing sent; the tab stays usable`, async () => {
      const { ctx, id, url } = await formTab(armLoad)
      const r = await call(ctx, 'navigate', { tab: id, url: srv.url('/next') })
      expect(r.ok).toBe(false)
      expect(r.code).toBe('navigation_failed')
      expect(r.delivery).toBe('not_sent')
      expect(r.message).toMatch(STAYED)
      expect(r.message).not.toMatch(/ERR_ABORTED|did not answer|never loaded/)
      expect(r.ms).toBeLessThan(6_000)
      expect(url()).toBe(srv.url('/form'))
      const after = await call(ctx, 'snapshot', { tab: id })
      expect(after.ok).toBe(true)
      expect(String(after.data.text)).toContain('Same site link')
    })

    run(`address on another site, opened from the page (${where}): the same plain reason, no 24 s of waiting, the tab is never marked as not loaded`, async () => {
      const { ctx, id, url } = await formTab(armLoad)
      const r = await call(ctx, 'navigate', { tab: id, url: srv.other('/next') })
      expect(r.ok).toBe(false)
      expect(r.code).toBe('navigation_failed')
      expect(r.delivery).toBe('not_sent')
      expect(r.message).toMatch(STAYED)
      expect(r.message).not.toMatch(/did not answer|never loaded/)
      expect(r.ms).toBeLessThan(6_000)
      expect(url()).toBe(srv.url('/form'))
      // not stuck: the page tools still work on the tab, and act still clicks
      const t = await snapshotText(ctx, id)
      expect(t).toContain('Same site link')
      const click = await call(ctx, 'act', { tab: id, kind: 'click', ref: refOf(t, 'Same site link') })
      expect(click.ok).toBe(true)
      expect(String(click.data.text)).toMatch(/asked whether to leave it; Acira chose to stay on the page/)
    })

    run(`reload (${where}): the same plain reason; the tab stays usable`, async () => {
      const { ctx, id } = await formTab(armLoad)
      const r = await call(ctx, 'navigate', { tab: id, action: 'reload' })
      expect(r.ok).toBe(false)
      expect(r.delivery).toBe('not_sent')
      expect(r.message).toMatch(STAYED)
      expect(r.message).not.toMatch(/did not answer|never loaded/)
      expect(r.ms).toBeLessThan(6_000)
      expect((await call(ctx, 'snapshot', { tab: id })).ok).toBe(true)
    })
  }

  run('back (from a page that asks to stay): the plain reason, the tab stays where it is', async () => {
    const host = await b!.host({ armLoad: true })
    hosts.push(host)
    const id = await host.add(srv.url('/second'))
    await host.tabs.get(id)!.page.goto(srv.url('/plain'))
    const ctx = makeCtx(host, [id])
    const t = await snapshotText(ctx, id)
    expect((await call(ctx, 'act', { tab: id, kind: 'type', ref: refOf(t, 'Draft'), text: 'x' })).ok).toBe(true)
    const r = await call(ctx, 'navigate', { tab: id, action: 'back' })
    expect(r.ok).toBe(false)
    expect(r.delivery).toBe('not_sent')
    expect(r.message).toMatch(STAYED)
    expect(String(host.tabs.get(id)!.page.url())).toBe(srv.url('/plain'))
  })

  run('the question is reported once: the step after the refused navigation does not repeat it as news', async () => {
    const { ctx, id } = await formTab(true)
    expect((await call(ctx, 'navigate', { tab: id, url: srv.url('/next') })).ok).toBe(false)
    const t = await snapshotText(ctx, id)
    const typed = await call(ctx, 'act', { tab: id, kind: 'type', ref: refOf(t, 'Draft'), text: ' more' })
    expect(typed.ok).toBe(true)
    expect(String(typed.data.text)).not.toMatch(/asked whether to leave/)
  })

  run('a page whose leave handler does not ask (it only tidies up) is left normally: the plain reason is never given by mistake', async () => {
    const host = await b!.host({ armLoad: true })
    hosts.push(host)
    const id = await host.add(srv.url('/form'))
    await host.tabs.get(id)!.page.evaluate("window.onbeforeunload=function(){ window.tidied = true }")
    const ctx = makeCtx(host, [id])
    const t = await snapshotText(ctx, id)
    expect((await call(ctx, 'act', { tab: id, kind: 'click', ref: refOf(t, 'Second') })).ok).toBe(true)
    expect(String(host.tabs.get(id)!.page.url())).toBe(srv.url('/second'))
    const r = await call(ctx, 'navigate', { tab: id, url: srv.url('/next') })
    expect(r.ok).toBe(true)
    expect(String(host.tabs.get(id)!.page.url())).toBe(srv.url('/next'))
  })

  run('the same address in a new tab still opens (the refusal is about leaving that page, not about the address)', async () => {
    const { ctx, id } = await formTab(true)
    expect((await call(ctx, 'navigate', { tab: id, url: srv.url('/next') })).ok).toBe(false)
    const opened = await call(ctx, 'tabs', { action: 'open', url: srv.url('/next') })
    expect(opened.ok).toBe(true)
    expect(String(opened.data.text)).toContain('arrived')
  })
})
