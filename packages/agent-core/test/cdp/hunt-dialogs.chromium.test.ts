// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (17 Dec 2026, browser area), finding F7: a page that asks confirm() / prompt() WHILE IT LOADS, in a REAL Chromium. Before the fix the navigation's own commit check
// (Page.getFrameTree) blocked behind the open dialog for 20 s; its time-out then read as a dead debugger (F7a: the time-out message says "detached"), the lease was taken again and the
// held dialog was dismissed as "stopped" on the way, and the step said nothing about it: the page's question was answered "No" with no word to the model or the person.
// Now navigate (like act) returns at once with dialogPending, every other tool waits for handle_dialog, and the answer reaches the page. Guards: dialogs from a cross-origin frame,
// an alert while loading, and the act path.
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
    '/home': page('<h1>Home</h1>', 'Home'),
    '/confirmload': page('<h1>Confirming</h1><p id=r>waiting</p><script>document.getElementById("r").textContent = confirm("Keep the draft?") ? "kept" : "dropped"</script>', 'Confirm'),
    '/promptload': page('<h1>Prompting</h1><p id=r>waiting</p><script>document.getElementById("r").textContent = "name=" + prompt("Your name?", "guest")</script>', 'Prompt'),
    '/alertload': page('<h1>Alerting</h1><script>alert("Welcome!")</script>', 'Alert'),
  })
  srv.route('/framed', page(`<h1>Framed</h1><iframe src="${srv.other('/frame')}" style="width:300px;height:80px"></iframe>`))
  srv.route('/frame', page(`<button onclick="document.body.append(confirm('Frame asks?') ? 'F-YES' : 'F-NO')">FrameConfirm</button>`))
}, 60_000)
afterAll(async () => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
  await b?.close()
  await srv?.close()
})

async function tabAt(path: string, armLoad = true) {
  const host = await b!.host({ armLoad })
  hosts.push(host)
  const id = await host.add(srv.url(path))
  const ctx = makeCtx(host, [id])
  const text = (sel: string): Promise<string> => host.tabs.get(id)!.page.evaluate(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? ''`)
  return { host, id, ctx, text }
}

const run = (name: string, fn: () => Promise<void>, timeout = 60_000) =>
  test(name, async (c) => {
    if (!b) return c.skip()
    await fn()
  }, timeout)

describe('F7: a confirm() / prompt() while the page loads', () => {
  for (const armLoad of [true, false]) {
    run(`navigate (${armLoad ? 'with' : 'without'} the shell load watch) returns at once with dialogPending; nothing else runs on the tab until it is answered; accept reaches the page`, async () => {
      const { ctx, id, text } = await tabAt('/home', armLoad)
      const r = await call(ctx, 'navigate', { tab: id, url: srv.url('/confirmload') })
      expect(r.ok).toBe(true)
      expect(r.ms).toBeLessThan(8_000)
      expect(r.data.effect).toBe('dialog')
      expect(r.data.dialogPending).toMatchObject({ type: 'confirm', message: 'Keep the draft?' })
      expect(String(r.data.text)).toMatch(/handle_dialog/)
      const busy = await call(ctx, 'snapshot', { tab: id })
      expect(busy.ok).toBe(false)
      expect(busy.code).toBe('page_busy')
      const answered = await call(ctx, 'handle_dialog', { tab: id, action: 'accept' })
      expect(answered.ok).toBe(true)
      expect(String(answered.data.text)).toMatch(/Accepted the confirm dialog/)
      expect(await text('#r')).toBe('kept')
      const after = await call(ctx, 'snapshot', { tab: id })
      expect(after.ok).toBe(true)
      expect(String(after.data.text)).toContain('kept')
    })
  }

  run('a prompt while loading: dialogPending with its default; the answer typed through handle_dialog reaches the page', async () => {
    const { ctx, id, text } = await tabAt('/home')
    const r = await call(ctx, 'navigate', { tab: id, url: srv.url('/promptload') })
    expect(r.ok).toBe(true)
    expect(r.data.dialogPending).toMatchObject({ type: 'prompt', message: 'Your name?', defaultPrompt: 'guest' })
    const answered = await call(ctx, 'handle_dialog', { tab: id, action: 'accept', text: 'Alice' })
    expect(answered.ok).toBe(true)
    expect(await text('#r')).toBe('name=Alice')
  })

  run('dismiss: the page gets "no", and the step after says nothing more about it', async () => {
    const { ctx, id, text } = await tabAt('/home')
    expect((await call(ctx, 'navigate', { tab: id, url: srv.url('/confirmload') })).data.dialogPending).toBeDefined()
    expect((await call(ctx, 'handle_dialog', { tab: id, action: 'dismiss' })).ok).toBe(true)
    expect(await text('#r')).toBe('dropped')
    const t = await call(ctx, 'snapshot', { tab: id })
    expect(t.ok).toBe(true)
    expect(String(t.data.text)).not.toMatch(/dialog/)
  })

  run('reload of a page that asks while it loads: dialogPending too', async () => {
    const { ctx, id, text } = await tabAt('/home')
    expect((await call(ctx, 'snapshot', { tab: id })).ok).toBe(true) // the agent works in the tab (attached)
    expect((await call(ctx, 'navigate', { tab: id, url: srv.url('/confirmload') })).data.dialogPending).toBeDefined()
    expect((await call(ctx, 'handle_dialog', { tab: id, action: 'dismiss' })).ok).toBe(true)
    expect(await text('#r')).toBe('dropped')
    const r = await call(ctx, 'navigate', { tab: id, action: 'reload' })
    expect(r.ok).toBe(true)
    expect(r.ms).toBeLessThan(8_000)
    expect(r.data.dialogPending).toMatchObject({ type: 'confirm', message: 'Keep the draft?' })
    expect((await call(ctx, 'handle_dialog', { tab: id, action: 'accept' })).ok).toBe(true)
    expect(await text('#r')).toBe('kept')
  })

  run('an alert while loading is closed by Acira and said once (guard)', async () => {
    const { ctx, id } = await tabAt('/home')
    const r = await call(ctx, 'navigate', { tab: id, url: srv.url('/alertload') })
    expect(r.ok).toBe(true)
    expect(String(r.data.text).split('Welcome!')).toHaveLength(2)
    expect(r.data.dialogPending).toBeUndefined()
  })

  run('a confirm from a cross-origin frame (an ad, a payment form) is held and answered like the page\'s own (guard)', async () => {
    const { ctx, id, host } = await tabAt('/framed')
    const t = await snapshotText(ctx, id)
    const r = await call(ctx, 'act', { tab: id, kind: 'click', ref: refOf(t, 'FrameConfirm') })
    expect(r.data.dialogPending).toMatchObject({ type: 'confirm', message: 'Frame asks?' })
    expect((await call(ctx, 'handle_dialog', { tab: id, action: 'dismiss' })).ok).toBe(true)
    const frame = host.tabs.get(id)!.page.frames().find((f: any) => /\/frame$/.test(f.url()))
    expect(await frame.evaluate('document.body.innerText')).toContain('F-NO')
  })
})
