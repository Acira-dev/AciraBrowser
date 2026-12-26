// SPDX-License-Identifier: AGPL-3.0-only
// REGFIX-B in a REAL Chromium: a page whose button calls alert() and then changes the page (the demo shop's "Product added"). One `act` click must be enough: the result says what the page
// showed, once, as a closed fact; no dialog is reported as waiting, so handle_dialog is never needed; and a later handle_dialog is a plain success, not an error that invites a retry.
// The REAL engine path is used: the real `act` tool, the real page session / DialogGate / Page.handleJavaScriptDialog, a real alert() that blocks the page until it is answered.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import { createBrowserTools } from '../../src/tools'
import type { AciraTool } from '../../src/contracts'
import { realChromium, type RealChromium } from '../helpers/real-chromium'
import { type FakeTransport, makeCtx, makeHost, tab } from '../tools/fakes'

let chrome: RealChromium | undefined
beforeAll(async () => {
  chrome = await realChromium()
}, 60_000)
afterAll(async () => {
  await chrome?.close()
})
const hosts: Array<ReturnType<typeof makeHost>> = []
afterEach(() => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
})
const byName = (name: string): AciraTool => {
  const t = createBrowserTools().find((x) => x.name === name)
  if (!t) throw new Error(`no tool ${name}`)
  return t
}
const html = (body: string): string => `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><meta charset="utf-8"><title>Shop</title><body>${body}</body>`)}`

describe('REGFIX-B real Chromium: alert() after a click', () => {
  test('one act: the message once, a page change, no dialog waiting; handle_dialog afterwards is a no-op success', async (ctx) => {
    if (!chrome) return ctx.skip()
    const p = await chrome.open(
      html(`<p id="status">Cart: empty</p><button id="add" onclick="alert('Product added'); document.getElementById('status').textContent='Cart: 1 item'">Add to cart</button>`),
      { sessions: true },
    )
    // Playwright answers a dialog itself unless a listener exists; a listener that does nothing leaves the answer to the engine's own gate (what the test is about)
    p.page.on('dialog', () => undefined)
    try {
      const host = makeHost({ tabs: [tab('t1', { url: 'https://example.com/' })], acquire: () => p.transport as unknown as FakeTransport })
      hosts.push(host)
      const tctx = makeCtx(host, ['t1'])
      const snap = byName('snapshot')
      const shot = await snap.run(tctx, { tab: 't1' }, await snap.facts(tctx, { tab: 't1' }))
      expect(shot.ok).toBe(true)
      const ref = /\[?(e\d+)\]?[^\n]*Add to cart/.exec(JSON.stringify((shot as { data?: unknown }).data).replace(/\\n/g, '\n'))?.[1] ?? 'e1'

      const act = byName('act')
      const args = act.inputSchema.parse({ tab: 't1', kind: 'click', ref })
      const r = await act.run(tctx, args, await act.facts(tctx, args))
      expect(r.ok).toBe(true)
      if (!r.ok) return
      const data = r.data as { text: string; effect?: string; dialogPending?: unknown }
      expect(data.dialogPending).toBeUndefined()
      expect(data.effect).not.toBe('dialog')
      expect(data.text.split('Product added')).toHaveLength(2) // exactly once
      expect(data.text).toContain('The page showed a message: "Product added". It is closed; nothing more to do.')
      expect(data.text).not.toMatch(/dialog\(s\) appeared|Effect: dialog/)
      // the page really changed behind the alert, and the engine's gate (not the test) closed it: the page is not frozen
      expect(await p.evaluate<string>('document.getElementById("status").textContent')).toBe('Cart: 1 item')

      const hd = byName('handle_dialog')
      const hargs = hd.inputSchema.parse({ tab: 't1', action: 'accept' })
      const hr = await hd.run(tctx, hargs, await hd.facts(tctx, hargs))
      expect(hr.ok).toBe(true)
      if (hr.ok) expect((hr.data as { text: string }).text).toContain('No dialog is open on this tab')
    } finally {
      await p.close()
    }
  }, 60_000)

  test('confirm() keeps its behaviour in a real browser: act returns dialogPending, accepting needs the gate; dismiss answers it', async (ctx) => {
    if (!chrome) return ctx.skip()
    const p = await chrome.open(
      html(`<p id="status">Items: 1</p><button id="del" onclick="if (confirm('Delete the item?')) document.getElementById('status').textContent='Items: 0'">Delete</button>`),
      { sessions: true },
    )
    p.page.on('dialog', () => undefined)
    try {
      const host = makeHost({ tabs: [tab('t1', { url: 'https://example.com/' })], acquire: () => p.transport as unknown as FakeTransport })
      hosts.push(host)
      const tctx = makeCtx(host, ['t1'])
      const snap = byName('snapshot')
      const shot = await snap.run(tctx, { tab: 't1' }, await snap.facts(tctx, { tab: 't1' }))
      const ref = /\[?(e\d+)\]?[^\n]*Delete/.exec(JSON.stringify((shot as { data?: unknown }).data).replace(/\\n/g, '\n'))?.[1] ?? 'e1'
      const act = byName('act')
      const args = act.inputSchema.parse({ tab: 't1', kind: 'click', ref })
      const r = await act.run(tctx, args, await act.facts(tctx, args))
      expect(r.ok).toBe(true)
      if (!r.ok) return
      expect(r.data).toMatchObject({ effect: 'dialog', dialogPending: { type: 'confirm', message: 'Delete the item?' } })
      const hd = byName('handle_dialog')
      const hargs = hd.inputSchema.parse({ tab: 't1', action: 'dismiss' })
      const hr = await hd.run(tctx, hargs, await hd.facts(tctx, hargs))
      expect(hr.ok).toBe(true)
      if (hr.ok) expect((hr.data as { text: string }).text).toContain('Dismissed the confirm dialog')
      expect(await p.evaluate<string>('document.getElementById("status").textContent')).toBe('Items: 1') // dismissed = nothing deleted
    } finally {
      await p.close()
    }
  }, 60_000)
})
