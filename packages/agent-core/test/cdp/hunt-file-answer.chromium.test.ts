// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (17 Dec 2026, browser area), finding F8: an address that answers with a FILE (Content-Disposition: attachment, a zip) instead of a page, in a REAL Chromium with
// the shell's load watch and download watch (as the app has them). Before the fix:
//   - navigate to it on the same site: "Navigation to ... failed: net::ERR_ABORTED", retryable, while the browser was saving the file (the file showed up in a LATER step's result);
//   - navigate to it on another site (opened from the page) and tabs open: nothing "committed", so the load was sent AGAIN (a second download of the same file), and after
//     2 x 12 s the step said "<site> did not answer. The page never loaded." and the tab was locked out of every page tool.
// Now the step says the address is a file and what the browser's downloads did with it, once, and nothing is fetched twice.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import { makeCtx } from '../tools/fakes'
import { call, refOf, snapshotText } from './hunt-common'
import { huntBrowser, huntServer, page, type HuntBrowser, type HuntHost, type HuntServer } from './hunt-host'

let b: HuntBrowser | undefined
let srv: HuntServer
const hosts: HuntHost[] = []
const FILE = (_q: unknown, res: import('node:http').ServerResponse): void => {
  res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="report.bin"' })
  res.end('xyz')
}
beforeAll(async () => {
  b = await huntBrowser()
  srv = await huntServer({ '/home': page('<h1>Home</h1><a href="/file">Get the report</a>', 'Home'), '/file': FILE, '/zip': (_q, res) => { res.writeHead(200, { 'content-type': 'application/zip' }); res.end('PK\u0003\u0004') }, '/next': page('<h1>Next</h1>') })
}, 60_000)
afterAll(async () => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
  await b?.close()
  await srv?.close()
})

async function home(armLoad = true) {
  const host = await b!.host({ armLoad })
  hosts.push(host)
  const id = await host.add(srv.url('/home'))
  srv.hits.clear()
  return { host, id, ctx: makeCtx(host, [id]), url: () => String(host.tabs.get(id)!.page.url()) }
}

const run = (name: string, fn: () => Promise<void>, timeout = 60_000) =>
  test(name, async (c) => {
    if (!b) return c.skip()
    await fn()
  }, timeout)

const FILE_WORDS = /is a file, not a page/

describe('F8: an address that answers with a file', () => {
  for (const armLoad of [true, false]) {
    run(`navigate, same site (${armLoad ? 'with' : 'without'} the load watch): the file is named in THIS step, fetched once, the tab stays on its page and usable`, async () => {
      const { host, id, ctx, url } = await home(armLoad)
      const r = await call(ctx, 'navigate', { tab: id, url: srv.url('/file') })
      expect(r.ok).toBe(true)
      expect(r.delivery).toBe('done')
      expect(String(r.data.text)).toMatch(FILE_WORDS)
      expect(String(r.data.text)).toContain('report.bin')
      expect(String(r.data.text)).not.toMatch(/ERR_ABORTED|did not answer|never loaded/)
      expect(srv.hits.get('/file')).toBe(1)
      expect(url()).toBe(srv.url('/home'))
      await new Promise((res) => setTimeout(res, 300))
      expect(host.downloadLog.filter((d) => d.filename === 'report.bin')).toHaveLength(1)
      const after = await call(ctx, 'snapshot', { tab: id })
      expect(after.ok).toBe(true)
      expect(String(after.data.text)).not.toMatch(/report\.bin/) // said once, in the step that caused it
    })

    run(`navigate, another site, opened from the page (${armLoad ? 'with' : 'without'} the load watch): one fetch, no 24 s, no "never loaded", the tab is not locked`, async () => {
      const { host, id, ctx, url } = await home(armLoad)
      const r = await call(ctx, 'navigate', { tab: id, url: srv.other('/file') })
      expect(r.ok).toBe(true)
      expect(String(r.data.text)).toMatch(FILE_WORDS)
      expect(String(r.data.text)).not.toMatch(/did not answer|never loaded/)
      expect(r.ms).toBeLessThan(8_000)
      expect(srv.hits.get('/file')).toBe(1)
      expect(url()).toBe(srv.url('/home'))
      await new Promise((res) => setTimeout(res, 300))
      expect(host.downloadLog.filter((d) => d.filename === 'report.bin')).toHaveLength(1)
      expect((await call(ctx, 'snapshot', { tab: id })).ok).toBe(true)
      // the same address again is not refused as "never loaded twice"
      const again = await call(ctx, 'navigate', { tab: id, url: srv.other('/file') })
      expect(again.ok).toBe(true)
    })
  }

  run('a file with no name (a zip by its type): the same, the step says it is a file', async () => {
    const { ctx, id } = await home()
    const r = await call(ctx, 'navigate', { tab: id, url: srv.url('/zip') })
    expect(r.ok).toBe(true)
    expect(String(r.data.text)).toMatch(FILE_WORDS)
    expect(srv.hits.get('/zip')).toBe(1)
  })

  run('tabs open of a file address: fetched once, no "did not answer", the new blank tab is not left behind', async () => {
    const { host, ctx } = await home()
    const before = (await host.listTabs()).length
    const r = await call(ctx, 'tabs', { action: 'open', url: srv.other('/file') })
    expect(String(r.ok ? r.data.text : r.message)).not.toMatch(/did not answer|never loaded/)
    expect(r.ok).toBe(true)
    expect(String(r.data.text)).toMatch(FILE_WORDS)
    expect(r.ms).toBeLessThan(10_000)
    expect(srv.hits.get('/file')).toBe(1)
    expect((await host.listTabs()).length).toBe(before)
  })

  run('a click on a link to a file (guard): reported as a download, fetched once', async () => {
    const { ctx, id } = await home()
    const t = await snapshotText(ctx, id)
    const r = await call(ctx, 'act', { tab: id, kind: 'click', ref: refOf(t, 'Get the report') })
    expect(r.ok).toBe(true)
    expect(String(r.data.text)).toContain('report.bin')
    expect(srv.hits.get('/file')).toBe(1)
  })

  run('an ordinary page right after a file is a normal navigation (guard)', async () => {
    const { ctx, id, url } = await home()
    expect((await call(ctx, 'navigate', { tab: id, url: srv.url('/file') })).ok).toBe(true)
    const r = await call(ctx, 'navigate', { tab: id, url: srv.url('/next') })
    expect(r.ok).toBe(true)
    expect(String(r.data.text)).not.toMatch(/report\.bin|is a file/)
    expect(url()).toBe(srv.url('/next'))
  })
})
