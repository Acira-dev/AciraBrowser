// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (17 Dec 2026, browser area), P8 for the policy hunt: TargetFacts.frameOrigin is the element's frame document's OWN origin, in a REAL Chromium, for every kind of frame
// a page can put a control in. "null" only for an opaque origin (a sandboxed frame, a data: frame); a same-site about:blank / srcdoc frame (rich-text editors write into those)
// reports its real, inherited origin, not "null" (location.origin would say "null" there and make an editor look like a foreign site).
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import { makeCtx } from '../tools/fakes'
import { refOf, snapshotText, toolNamed } from './hunt-common'
import { huntBrowser, huntServer, page, type HuntBrowser, type HuntHost, type HuntServer } from './hunt-host'

let b: HuntBrowser | undefined
let srv: HuntServer
const hosts: HuntHost[] = []
beforeAll(async () => {
  b = await huntBrowser()
  srv = await huntServer({ '/same': page('<input aria-label="SameFrame">'), '/other': page('<input aria-label="OtherFrame">') })
  srv.route('/frames', page(`<h1>Frames</h1><input aria-label="TopField">
<iframe src="/same" style="height:40px"></iframe>
<iframe src="${srv.other('/other')}" style="height:40px"></iframe>
<iframe id=blank style="height:40px"></iframe>
<iframe srcdoc="<input aria-label='SrcdocField'>" style="height:40px"></iframe>
<iframe sandbox="allow-scripts" srcdoc="<input aria-label='SandboxField'>" style="height:40px"></iframe>
<iframe src="data:text/html,<input aria-label='DataField'>" style="height:40px"></iframe>
<script>var d=document.getElementById('blank').contentDocument;d.open();d.write("<input aria-label='BlankField'>");d.close()</script>`))
}, 60_000)
afterAll(async () => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
  await b?.close()
  await srv?.close()
})

const run = (name: string, fn: () => Promise<void>, timeout = 60_000) =>
  test(name, async (c) => {
    if (!b) return c.skip()
    await fn()
  }, timeout)

describe('P8: frameOrigin of the element\'s frame', () => {
  run('main frame, same-site frame, foreign frame, written about:blank, srcdoc: their real origins; sandboxed and data: frames: "null"', async () => {
    const host = await b!.host()
    hosts.push(host)
    const id = await host.add(srv.url('/frames'))
    await host.tabs.get(id)!.page.waitForTimeout(500)
    const ctx = makeCtx(host, [id])
    const t = await snapshotText(ctx, id)
    const act = toolNamed('act')
    const originOf = async (name: string): Promise<string | undefined> => {
      const ref = refOf(t, name)
      expect(ref, name).toBeDefined()
      const args = act.inputSchema.parse({ tab: id, kind: 'fill', ref, text: 'x' })
      const facts = await act.facts(ctx, args)
      return (facts.target as { frameOrigin?: string } | undefined)?.frameOrigin
    }
    expect(await originOf('TopField')).toBe(srv.origin)
    expect(await originOf('SameFrame')).toBe(srv.origin)
    expect(await originOf('OtherFrame')).toBe(srv.otherOrigin)
    expect(await originOf('BlankField')).toBe(srv.origin)
    expect(await originOf('SrcdocField')).toBe(srv.origin)
    expect(await originOf('SandboxField')).toBe('null')
    expect(await originOf('DataField')).toBe('null')
  })
})
