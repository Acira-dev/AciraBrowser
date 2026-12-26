// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (17 Dec 2026, browser area), in a REAL Chromium with a host shaped like the browser's (its tab list carries NO claim, as desktop/agent/browser-host.cjs infoOf):
//   F12: `tabs close` refused every tab ("was not opened by the agent"), the agent's own too, and `tabs open` never found an address already open in the agent's own tab: the
//        tools read the claim from the browser's tab list, which never has one.
//   F3, the team's ruling: on a tab the agent opened itself, while the person has not typed or clicked in it, a page's "Leave this page?" is answered "leave" (the only
//        unsaved changes are the agent's own typing). On the person's tabs, or one the person worked in, the answer stays "stay" (test/cdp/hunt-nav-stay.chromium.test.ts).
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
    '/form': page(`<h1>Draft</h1><input aria-label="Draft" oninput="window.onbeforeunload=function(e){e.preventDefault();e.returnValue='unsaved'}"><a href="/next">Same site link</a>`, 'Form'),
    '/next': page('<h1>Next</h1><p>arrived</p>', 'Next'),
    '/home': page('<h1>Home</h1>', 'Home'),
  })
}, 60_000)
afterAll(async () => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
  await b?.close()
  await srv?.close()
})

async function agentTab(path: string) {
  const host = await b!.host({ armLoad: true })
  hosts.push(host)
  const ctx = makeCtx(host, [])
  const opened = await call(ctx, 'tabs', { action: 'open', url: srv.url(path) })
  expect(opened.ok).toBe(true)
  const id = String(opened.data.tab)
  expect(host.tabs.get(id)).toBeDefined()
  return { host, ctx, id, url: () => String(host.tabs.get(id)!.page.url()) }
}

async function typed(ctx: Parameters<typeof call>[0], id: string) {
  const t = await snapshotText(ctx, id)
  expect((await call(ctx, 'act', { tab: id, kind: 'type', ref: refOf(t, 'Draft'), text: 'agent words' })).ok).toBe(true)
  return t
}

const run = (name: string, fn: () => Promise<void>, timeout = 60_000) =>
  test(name, async (c) => {
    if (!b) return c.skip()
    await fn()
  }, timeout)

describe('F12: the agent\'s own tabs, with a browser whose tab list has no claims', () => {
  run('tabs close closes a tab the agent opened', async () => {
    const { host, ctx, id } = await agentTab('/home')
    const r = await call(ctx, 'tabs', { action: 'close', tab: id })
    expect(r.ok).toBe(true)
    expect(await host.getTab(id)).toBeUndefined()
  })
  run('tabs close still refuses a tab the person opened (lent to the task)', async () => {
    const { host, ctx } = await agentTab('/home')
    const mine = await host.add(srv.url('/next'))
    ctx.claimTab(mine, 'borrowed')
    const r = await call(ctx, 'tabs', { action: 'close', tab: mine })
    expect(r.ok).toBe(false)
    expect(r.code).toBe('blocked_by_policy')
    expect(await host.getTab(mine)).toBeDefined()
  })
  run('the same address again is the agent\'s own tab already holding it, not a second tab; the list marks it owned', async () => {
    const { host, ctx, id } = await agentTab('/home')
    const before = (await host.listTabs()).length
    const again = await call(ctx, 'tabs', { action: 'open', url: srv.url('/home') })
    expect(again.ok).toBe(true)
    expect(again.data.tab).toBe(id)
    expect(again.data.reused).toBe(true)
    expect((await host.listTabs()).length).toBe(before)
    const list = await call(ctx, 'tabs', { action: 'list' })
    expect(String(list.data.text)).toMatch(new RegExp(`${id} \\|[^\\n]*\\| owned`))
  })
})

describe('F3 ruling: the agent may leave a page of its own tab that only holds its own typing', () => {
  run('navigate away from its own tab after typing: it leaves, and says why', async () => {
    const { ctx, id, url } = await agentTab('/form')
    await typed(ctx, id)
    const r = await call(ctx, 'navigate', { tab: id, url: srv.url('/next') })
    expect(r.ok).toBe(true)
    expect(url()).toBe(srv.url('/next'))
    expect(String(r.data.text)).toMatch(/only held what Acira had typed in this tab of its own, so Acira left it/)
  })
  run('a link it clicks on its own tab leaves the page too', async () => {
    const { ctx, id, url } = await agentTab('/form')
    const t = await typed(ctx, id)
    const r = await call(ctx, 'act', { tab: id, kind: 'click', ref: refOf(t, 'Same site link') })
    expect(r.ok).toBe(true)
    await new Promise((res) => setTimeout(res, 300))
    expect(url()).toBe(srv.url('/next'))
  })
  run('reload of its own tab reloads (the typing was its own)', async () => {
    const { ctx, id, host } = await agentTab('/form')
    await typed(ctx, id)
    const r = await call(ctx, 'navigate', { tab: id, action: 'reload' })
    expect(r.ok).toBe(true)
    expect(await host.tabs.get(id)!.page.evaluate("document.querySelector('input').value")).toBe('')
  })
  run('the person typed or clicked in that tab: their changes may be in it, so it stays (the plain reason, nothing sent)', async () => {
    const { ctx, id, host, url } = await agentTab('/form')
    await typed(ctx, id)
    host.personInput(id)
    const r = await call(ctx, 'navigate', { tab: id, url: srv.url('/next') })
    expect(r.ok).toBe(false)
    expect(r.delivery).toBe('not_sent')
    expect(r.message).toMatch(/asked whether to leave it/)
    expect(url()).toBe(srv.url('/form'))
  })
  run('the person\'s own tab lent to the task: it stays, as always', async () => {
    const { ctx, host } = await agentTab('/home')
    const mine = await host.add(srv.url('/form'))
    ctx.claimTab(mine, 'borrowed')
    await typed(ctx, mine)
    const r = await call(ctx, 'navigate', { tab: mine, url: srv.url('/next') })
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/asked whether to leave it/)
    expect(String(host.tabs.get(mine)!.page.url())).toBe(srv.url('/form'))
  })
  run('outside the agent\'s own step (the page asks on its own, e.g. a timer): never answered "leave"', async () => {
    const { ctx, id, host, url } = await agentTab('/form')
    await typed(ctx, id)
    // the page navigates itself a moment after the step ended: no agent step holds the permission
    await host.tabs.get(id)!.page.evaluate(`setTimeout(function(){ location.href = ${JSON.stringify(srv.url('/next'))} }, 50)`)
    await new Promise((res) => setTimeout(res, 800))
    expect(url()).toBe(srv.url('/form'))
  })
})
