// SPDX-License-Identifier: AGPL-3.0-only
// Agent review round 2 (review), finding C1: the download tool pressed a link to a file the browser shows in the tab (a PDF): the tab moved to the file and the answer said only "the page did not
// announce a download (it may still be starting, or the click navigated instead)". The answer now says what happened and the normal way on: the same address through the download tool's url.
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
    '/docs': page('<a href="/files/report.pdf">Annual report (PDF)</a> <a href="/files/data.csv" download>Export data</a>', 'Docs'),
    '/files/report.pdf': (_q, res) => { res.writeHead(200, { 'content-type': 'application/pdf' }); res.end('%PDF-1.4 x') },
    '/files/data.csv': (_q, res) => { res.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="data.csv"' }); res.end('a,b') },
  })
}, 60_000)
afterAll(async () => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
  await b?.close()
  await srv?.close()
})

async function open() {
  const host = await b!.host()
  hosts.push(host)
  const id = await host.add(srv.url('/docs'))
  await host.tabs.get(id)!.page.waitForTimeout(300)
  const ctx = makeCtx(host, [id])
  return { host, id, ctx, t: await snapshotText(ctx, id) }
}
const run = (name: string, fn: () => Promise<void>) => test(name, async (c) => { if (!b) return c.skip(); await fn() }, 60_000)

describe('C1: a link to a file the tab shows', () => {
  run('the answer says the tab opened the file and how to save it', async () => {
    const s = await open()
    const r = await call(s.ctx, 'download', { tab: s.id, ref: refOf(s.t, 'Annual report (PDF)') })
    expect(r.ok).toBe(true)
    const text = String(r.data?.text)
    expect(text).toContain('/files/report.pdf')
    expect(text).toMatch(/call download again with url/i)
    expect(r.data?.started).toBe(false)
  })
  run('a link that really downloads is unchanged', async () => {
    const s = await open()
    const r = await call(s.ctx, 'download', { tab: s.id, ref: refOf(s.t, 'Export data') })
    expect(r.ok).toBe(true)
    expect(String(r.data?.text)).toContain('data.csv')
    expect(String(r.data?.text)).not.toMatch(/download again with url/i)
  })
})
