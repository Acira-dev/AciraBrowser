// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (17 Dec 2026, browser area), finding F11: act press with key "Space" (the name the tool lists) sent the DOM key "Space" instead of " ". A person's space bar has
// key " ", and that is what Chromium's buttons, checkboxes and most pages listen for: "Space" on a focused button or checkbox did nothing (key " " worked). Guards for the other keys
// people use to drive forms (Enter submits, Tab moves on, a space typed into a field is a space).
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
    '/keys': page(`<h1>Keys</h1>
<button onclick="document.getElementById('o').textContent='button pressed'">Go</button>
<label><input type=checkbox id=c>Agree</label>
<div role=button tabindex=0 aria-label="Custom" onkeydown="if(event.key===' '||event.key==='Enter'){document.getElementById('o').textContent='custom '+JSON.stringify(event.key)}">Custom</div>
<form onsubmit="event.preventDefault();document.getElementById('o').textContent='submitted '+document.getElementById('q').value"><input id=q aria-label="Query"><input id=q2 aria-label="Second"><button type=submit>Search</button></form>
<p id=o>-</p>`, 'Keys'),
  })
}, 60_000)
afterAll(async () => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
  await b?.close()
  await srv?.close()
})

async function keys() {
  const host = await b!.host()
  hosts.push(host)
  const id = await host.add(srv.url('/keys'))
  const ctx = makeCtx(host, [id])
  const t = await snapshotText(ctx, id)
  const pg = host.tabs.get(id)!.page
  return { ctx, id, t, out: (): Promise<string> => pg.evaluate("document.getElementById('o').textContent"), pg }
}

const run = (name: string, fn: () => Promise<void>, timeout = 60_000) =>
  test(name, async (c) => {
    if (!b) return c.skip()
    await fn()
  }, timeout)

describe('F11: the space bar', () => {
  run('"Space" on a focused button presses it, as the space bar does', async () => {
    const { ctx, id, t, out } = await keys()
    expect((await call(ctx, 'act', { tab: id, kind: 'press', ref: refOf(t, 'Go'), key: 'Space' })).ok).toBe(true)
    expect(await out()).toBe('button pressed')
  })
  run('"Space" on a focused checkbox ticks it', async () => {
    const { ctx, id, t, pg } = await keys()
    expect((await call(ctx, 'act', { tab: id, kind: 'press', ref: refOf(t, 'Agree'), key: 'Space' })).ok).toBe(true)
    expect(await pg.evaluate("document.getElementById('c').checked")).toBe(true)
  })
  run('a page that listens for the key itself sees " " for "Space" and for " " alike', async () => {
    const { ctx, id, t, out } = await keys()
    for (const key of ['Space', ' ']) {
      expect((await call(ctx, 'act', { tab: id, kind: 'press', ref: refOf(t, 'Custom'), key })).ok).toBe(true)
      expect(await out()).toBe('custom " "')
    }
  })
})

describe('keys that drive forms (guards)', () => {
  run('Enter in a field submits its form; a space pressed in a field is a space', async () => {
    const { ctx, id, t, out, pg } = await keys()
    expect((await call(ctx, 'act', { tab: id, kind: 'type', ref: refOf(t, 'Query'), text: 'red' })).ok).toBe(true)
    expect((await call(ctx, 'act', { tab: id, kind: 'press', ref: refOf(t, 'Query'), key: 'Space' })).ok).toBe(true)
    expect(await pg.evaluate("document.getElementById('q').value")).toBe('red ')
    expect((await call(ctx, 'act', { tab: id, kind: 'press', ref: refOf(t, 'Query'), key: 'Enter' })).ok).toBe(true)
    expect(await out()).toBe('submitted red ')
  })
  run('Tab moves the focus to the next field; Shift+Tab back', async () => {
    const { ctx, id, t, pg } = await keys()
    expect((await call(ctx, 'act', { tab: id, kind: 'press', ref: refOf(t, 'Query'), key: 'Tab' })).ok).toBe(true)
    expect(await pg.evaluate('document.activeElement.id')).toBe('q2')
    expect((await call(ctx, 'act', { tab: id, kind: 'press', key: 'Shift+Tab' })).ok).toBe(true)
    expect(await pg.evaluate('document.activeElement.id')).toBe('q')
  })
})
